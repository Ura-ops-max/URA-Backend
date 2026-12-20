/** Read-only ownership and legacy-payment inventory. No provider calls or writes. */
import 'dotenv/config';
import mongoose from 'mongoose';
import { User } from '@/models/user-model';
import { Business } from '@/models/business-model';
import Order from '@/models/order-model';

async function main() {
  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is not set; run this read-only report on an authorised database connection.');
  await mongoose.connect(process.env.MONGODB_URI, process.env.DB_NAME ? { dbName: process.env.DB_NAME } : {});
  const [users, stores, unsettledOrders] = await Promise.all([
    User.find({}).select('_id email firstName lastName phone nuvionAccountId nuvionBan').lean(),
    Business.find({}).select('_id owner businessName contact checkout').lean(),
    Order.find({ $or: [{ paymentStatus: { $in: ['pending', 'failed'] } }, { paylukState: { $exists: true, $nin: ['completed', 'claimed', 'refunded'] } }] })
      .select('_id business user orderNumber paymentStatus paylukState paylukStatus payment paymentAttempts nuvionInflowTransferId')
      .lean(),
  ]);
  const byBusiness = new Map(stores.map(store => [String(store._id), store]));
  const grouped = new Map<string, any>();
  for (const user of users) grouped.set(String(user._id), {
    ownerId: String(user._id), ownerEmail: user.email,
    missingOwnerContact: !user.phone,
    existingNuvionAccountId: user.nuvionAccountId || null,
    existingNuvionBan: user.nuvionBan ? `${String(user.nuvionBan).slice(0, 3)}…${String(user.nuvionBan).slice(-3)}` : null,
    stores: [], legacyUnsettledOrders: [],
  });
  for (const store of stores) {
    const key = String(store.owner);
    const group = grouped.get(key) || { ownerId: key, ownerEmail: null, missingOwnerContact: true, existingNuvionAccountId: null, existingNuvionBan: null, stores: [], legacyUnsettledOrders: [] };
    group.stores.push({
      businessId: String(store._id), name: store.businessName,
      missingStoreContact: !store.contact?.phone && !store.contact?.email,
      legalMerchantId: store.checkout?.flutterwave?.legalMerchantId || store.checkout?.nuvion?.legalMerchantId || null,
      providerAccountIdsPresent: { nuvion: Boolean(store.checkout?.nuvion?.receivingAccountId), flutterwaveSubaccount: Boolean(store.checkout?.flutterwave?.subaccountId) },
      activeRoutes: { nuvion: store.checkout?.nuvion?.status === 'active', flutterwave: store.checkout?.flutterwave?.status === 'active' },
    });
    grouped.set(key, group);
  }
  for (const order of unsettledOrders) {
    const store = byBusiness.get(String(order.business));
    const ownerId = store ? String(store.owner) : String(order.user || 'unknown-owner');
    const group = grouped.get(ownerId) || { ownerId, ownerEmail: null, missingOwnerContact: true, existingNuvionAccountId: null, existingNuvionBan: null, stores: [], legacyUnsettledOrders: [] };
    group.legacyUnsettledOrders.push({ orderNumber: order.orderNumber, businessId: String(order.business), paymentStatus: order.paymentStatus, paylukState: order.paylukState || order.paylukStatus || null, providerIdsPresent: Boolean(order.payment?.transactionRef || order.nuvionInflowTransferId || order.paymentAttempts?.length) });
    grouped.set(ownerId, group);
  }
  console.log(JSON.stringify({ readOnly: true, owners: grouped.size, unresolvedPaylukStatementReconciliation: 'Provider statements or authorised exports were not queried by this script.', groups: [...grouped.values()] }, null, 2));
  await mongoose.disconnect();
}

main().catch(async error => { console.error(error.message || error); await mongoose.disconnect().catch(() => {}); process.exitCode = 1; });
