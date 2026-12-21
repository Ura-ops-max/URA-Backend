import mongoose, { Schema, Document } from 'mongoose';

export enum OrderStatus {
  PENDING = 'pending',
  PROCESSING = 'processing',
  SHIPPED = 'shipped',
  DELIVERED = 'delivered',
  CANCELLED = 'cancelled',
  REFUNDED = 'refunded',
}

export interface IOrderItem {
  product: mongoose.Types.ObjectId;
  name: string; // Snapshot of name
  price: number; // Snapshot of price at time of purchase
  quantity: number;
  image: string;
}

export interface IPaymentDetails {
  provider: 'nuvion' | 'flutterwave' | 'manual';
  transactionRef: string;
  details?: any;
}

export interface IPaymentAttempt {
  provider: 'nuvion' | 'flutterwave';
  method: 'bank_transfer' | 'card';
  reference: string;
  idempotencyKey: string;
  status: 'pending' | 'paid' | 'failed' | 'review' | 'unknown';
  amountKobo: number;
  currency: 'NGN';
  providerEnvironment?: 'sandbox' | 'production';
  providerAccountId?: string;
  settlementDestinationId?: string;
  platformChargeKobo?: number;
  providerApiVersion?: string;
  providerTransactionId?: string;
  checkoutUrl?: string;
  createdAt: Date;
  verifiedAt?: Date;
}

export interface IDisputeEntry {
  from: 'buyer' | 'seller';
  name: string | null;
  message: string | null;
  proofUrl: string | null;
  at: Date;
}

export interface IOrder extends Document {
  user?: mongoose.Types.ObjectId;
  publicCheckout?: boolean;
  /** Guest checkout keeps no User or Nuvion entity. Access is hash-only. */
  guest?: { email?: string; phone: string; firstName?: string; lastName?: string };
  guestAccessTokenHash?: string;
  guestAccessExpiresAt?: Date;
  guestCheckoutIdempotencyKey?: string;
  business: mongoose.Types.ObjectId;
  items: IOrderItem[];
  /** Items subtotal + deliveryFee — this is what the buyer is charged. */
  totalAmount: number;
  /** Fez shipping cost. 0 for direct/pickup payments. */
  deliveryFee: number;
  deliveryMethod: 'delivery' | 'pickup';
  shippingAddress: {
    fullAddress: string;
    city: string;
    state?: string;
    phone: string;
    /** Optional, from the buyer's phone location: more accurate courier quotes. */
    latitude?: number;
    longitude?: number;
  };
  status: OrderStatus;
  paymentStatus: 'pending' | 'paid' | 'failed';
  fulfilmentStatus?: 'payment_setup_required' | 'unpaid_reservation' | 'paid' | 'packed' | 'ready' | 'collected' | 'delivered' | 'cancelled';
  purchaseRequestStatus?: 'waiting_for_payment_setup' | 'ready_to_pay';
  settlementStatus?: 'not_applicable' | 'pending' | 'settled' | 'failed' | 'review';
  refundStatus?: 'none' | 'pending' | 'partial' | 'refunded' | 'disputed';
  paymentMethod: 'card' | 'transfer' | 'wallet' | 'reservation' | 'request';
  pickupReservationStatus?: 'reserved' | 'collected' | 'cancelled' | 'expired';
  pickupReservationExpiresAt?: Date;
  pickupPaymentAudit?: Array<{ actor: mongoose.Types.ObjectId; method: 'cash' | 'pos' | 'other'; amountKobo: number; recordedAt: Date; note?: string }>;
  payment?: IPaymentDetails;
  paymentAttempts?: IPaymentAttempt[];
  nuvionCollectionAccountId?: string;
  nuvionCollectionBan?: string;
  nuvionAccountNumber?: string;
  nuvionBankName?: string;
  nuvionAccountName?: string;
  nuvionInflowTransferId?: string;
  nuvionFeeSplitTransferId?: string;
  nuvionReleaseTransferId?: string;
  nuvionRefundTransferId?: string;
  disputeEntries?: IDisputeEntry[];
  paidAt?: Date;
  trackingNumber?: string;
  /** How it reaches the buyer: Fez or Chowdeck rider, buyer collects, or the shop delivers itself. */
  fulfilment?: 'fez' | 'chowdeck' | 'pickup' | 'seller_delivery';
  orderNumber: string;
  /** Stock was taken off the shelf at checkout and not yet released. */
  stockReserved?: boolean;
  /** Unpaid by then → the held stock goes back on the shelf. */
  reservedUntil?: Date;

  // ── Payluk payment (all optional; older orders don't have them) ──────────
  /** normal = released to the seller as soon as it's paid; protected = held. */
  paymentType?: 'normal' | 'protected';
  /** Checkout references sent to the SDK, one per attempt (unique per attempt). */
  paylukReferences?: string[];
  /** Last escrow state/status we saw from Payluk. */
  paylukState?: string;
  paylukStatus?: string;
  /** Goods subtotal = the escrow amount = the seller's payout before fees. */
  itemsTotal?: number;
  /** URA's platform charge, in additionalFee with delivery. */
  platformFee?: number;
  /** Delivery fee charged to the buyer (= Fez quote at checkout). */
  deliveryFeeCharged?: number;
  /** What Fez quoted for the delivery. URA pays Fez from its own account. */
  fezCost?: number;
  riderBookedAt?: Date;
  // ── Courier (Chowdeck Relay or Fez), all optional ───────────────────────
  /** Which courier priced the delivery at checkout (booking uses the same). */
  deliveryProvider?: 'fez' | 'chowdeck';
  /** What Chowdeck charges URA's Relay wallet (naira). */
  chowdeckCost?: number;
  /** Live tracking page from the courier (Chowdeck). */
  trackingUrl?: string;
  /** 4-digit PIN the rider asks for at handover. Only ever shown to the buyer. */
  deliveryPin?: number;
  /** Courier status: booked, awaiting_pickup, in_transit, arrived, delivered, cancelled, failed. */
  deliveryStatus?: string;
  deliveryUpdatedAt?: Date;
  /** Payluk paid URA's additionalFee (payment.delivery.success). */
  deliveryFeeReceived?: number;
  deliveryFeeReceivedAt?: Date;
  /** Payluk paid URA's commission share (payment.commission.success). */
  commissionReceived?: number;
  commissionReceivedAt?: Date;
  /** Normal orders: release requested from Payluk. */
  releaseRequestedAt?: Date;
  /** The escrow completed/claimed: the seller has been paid. */
  payoutReleasedAt?: Date;
  /** Buyer-Protected disputes. */
  disputeStatus?: 'open' | 'investigating' | 'refunded' | 'split' | 'resolved';
  disputedAt?: Date;
  splitDetails?: { sellerAmount?: number; buyerAmount?: number; pool?: number };
  /** Needs a person: e.g. Payluk refused the release with 401. */
  adminFlag?: { reason: string; at: Date };

  // ── Order actions (Part 2) ─────────────────────────────────────────────
  cancelledAt?: Date;
  /** The shop can't fill a paid Buyer-Protected order; the buyer gets a refund. */
  rejectedAt?: Date;
  rejectReason?: string;
  /** Stock already put back (so a later refund doesn't add it twice). */
  stockRestoredAt?: Date;
  buyerReportedAt?: Date;
  sellerRespondedAt?: Date;
  /** Payluk lets the seller claim one day after the delivery window. */
  claimableAt?: Date;
  /** Buyer-Protected: paid to the shop automatically at this time (Part 4). */
  autoReleaseAt?: Date;
  /** Wait used when no product has a delivery time. */
  autoReleaseDays?: number;
  /** The buyer was told "Your money goes to <shop> in 6 hours". */
  autoReleaseWarnedAt?: Date;
  /** Who asked Payluk to release (set before the call). */
  releaseRequestedBy?: 'buyer' | 'auto';
  /** Who released the money: the buyer, the auto-release job, or an admin. */
  releasedBy?: 'buyer' | 'auto' | 'admin';
}

const OrderSchema: Schema = new Schema(
  {
    user: { type: Schema.Types.ObjectId, ref: 'User', required: false, index: true },
    publicCheckout: { type: Boolean, default: false, index: true },
    guest: {
      email: { type: String, trim: true, lowercase: true },
      phone: { type: String, trim: true },
      firstName: { type: String, trim: true },
      lastName: { type: String, trim: true },
    },
    guestAccessTokenHash: { type: String, select: false, sparse: true, unique: true },
    guestAccessExpiresAt: { type: Date, index: true },
    guestCheckoutIdempotencyKey: { type: String, sparse: true, unique: true, select: false },
    business: { type: Schema.Types.ObjectId, ref: 'Business', required: true },
    orderNumber: { type: String, required: true, unique: true },
    items: [
      {
        product: { type: Schema.Types.ObjectId, ref: 'Product' },
        name: { type: String, required: true },
        price: { type: Number, required: true },
        quantity: { type: Number, required: true },
        image: { type: String },
      },
    ],
    totalAmount: { type: Number, required: true },
    deliveryFee: { type: Number, default: 0 },
    deliveryMethod: { type: String, enum: ['delivery', 'pickup'], default: 'pickup' },
    shippingAddress: {
      // Street/city are optional — checkout collects state + phone, and the
      // rest is pulled from the saved profile when available.
      fullAddress: { type: String },
      city: { type: String },
      state: { type: String },
      phone: { type: String, required: true },
      latitude: { type: Number },
      longitude: { type: Number },
    },
    status: {
      type: String,
      enum: Object.values(OrderStatus),
      default: OrderStatus.PENDING,
    },
    paymentStatus: {
      type: String,
      enum: ['pending', 'paid', 'failed'],
      default: 'pending',
    },
    fulfilmentStatus: { type: String, enum: ['payment_setup_required', 'unpaid_reservation', 'paid', 'packed', 'ready', 'collected', 'delivered', 'cancelled'], index: true },
    purchaseRequestStatus: { type: String, enum: ['waiting_for_payment_setup', 'ready_to_pay'], index: true },
    settlementStatus: { type: String, enum: ['not_applicable', 'pending', 'settled', 'failed', 'review'], default: 'not_applicable', index: true },
    refundStatus: { type: String, enum: ['none', 'pending', 'partial', 'refunded', 'disputed'], default: 'none', index: true },
    paymentMethod: { type: String, enum: ['card', 'transfer', 'wallet', 'reservation', 'request'], required: true },
    pickupReservationStatus: { type: String, enum: ['reserved', 'collected', 'cancelled', 'expired'] },
    pickupReservationExpiresAt: { type: Date, index: true },
    pickupPaymentAudit: [{
      actor: { type: Schema.Types.ObjectId, ref: 'User', required: true },
      method: { type: String, enum: ['cash', 'pos', 'other'], required: true },
      amountKobo: { type: Number, required: true, min: 1 },
      recordedAt: { type: Date, default: Date.now, required: true },
      note: { type: String, maxlength: 300 },
    }],
    payment: {
      provider: String,
      transactionRef: String,
      details: Schema.Types.Mixed,
    },
    paymentAttempts: [
      {
        provider: { type: String, enum: ['nuvion', 'flutterwave'], required: true },
        method: { type: String, enum: ['bank_transfer', 'card'], required: true },
        reference: { type: String, required: true },
        idempotencyKey: { type: String, required: true },
        status: { type: String, enum: ['pending', 'paid', 'failed', 'review', 'unknown'], default: 'pending' },
        amountKobo: { type: Number, required: true },
        currency: { type: String, enum: ['NGN'], default: 'NGN' },
        providerEnvironment: { type: String, enum: ['sandbox', 'production'] },
        providerAccountId: { type: String },
        settlementDestinationId: { type: String },
        platformChargeKobo: { type: Number, min: 0 },
        providerApiVersion: { type: String },
        providerTransactionId: String,
        checkoutUrl: String,
        createdAt: { type: Date, default: Date.now },
        verifiedAt: Date,
      },
    ],

    nuvionCollectionAccountId: { type: String },
    nuvionCollectionBan: { type: String },
    nuvionAccountNumber: { type: String },
    nuvionBankName: { type: String },
    nuvionAccountName: { type: String },
    nuvionInflowTransferId: { type: String, sparse: true, index: true },
    nuvionFeeSplitTransferId: { type: String },
    nuvionReleaseTransferId: { type: String },
    nuvionRefundTransferId: { type: String },
    disputeEntries: [
      {
        from: { type: String, enum: ['buyer', 'seller'] },
        name: { type: String, default: null },
        message: { type: String, default: null },
        proofUrl: { type: String, default: null },
        at: { type: Date, default: () => new Date() },
      },
    ],
    paidAt: Date,
    trackingNumber: { type: String },
    fulfilment: { type: String, enum: ['fez', 'chowdeck', 'pickup', 'seller_delivery'] },
    stockReserved: { type: Boolean, default: false },
    reservedUntil: { type: Date },

    paymentType: { type: String, enum: ['normal', 'protected'] },
    paylukReferences: { type: [String], default: undefined },
    paylukState: { type: String },
    paylukStatus: { type: String },
    itemsTotal: { type: Number },
    platformFee: { type: Number },
    deliveryFeeCharged: { type: Number },
    fezCost: { type: Number },
    riderBookedAt: { type: Date },
    deliveryProvider: { type: String, enum: ['fez', 'chowdeck'] },
    chowdeckCost: { type: Number },
    trackingUrl: { type: String },
    // Hidden from every query unless asked for (.select('+deliveryPin')), so
    // it can't leak to the seller, lists or notices by accident.
    deliveryPin: { type: Number, select: false },
    deliveryStatus: { type: String },
    deliveryUpdatedAt: { type: Date },
    deliveryFeeReceived: { type: Number },
    deliveryFeeReceivedAt: { type: Date },
    commissionReceived: { type: Number },
    commissionReceivedAt: { type: Date },
    releaseRequestedAt: { type: Date },
    payoutReleasedAt: { type: Date },
    disputeStatus: {
      type: String,
      enum: ['open', 'investigating', 'refunded', 'split', 'resolved'],
    },
    disputedAt: { type: Date },
    splitDetails: { sellerAmount: Number, buyerAmount: Number, pool: Number },
    adminFlag: { reason: String, at: Date },
    cancelledAt: { type: Date },
    rejectedAt: { type: Date },
    rejectReason: { type: String, maxlength: 300 },
    stockRestoredAt: { type: Date },
    buyerReportedAt: { type: Date },
    sellerRespondedAt: { type: Date },
    claimableAt: { type: Date },
    autoReleaseAt: { type: Date },
    autoReleaseDays: { type: Number, default: 1, min: 1, max: 30 },
    autoReleaseWarnedAt: { type: Date },
    releaseRequestedBy: { type: String, enum: ['buyer', 'auto'] },
    releasedBy: { type: String, enum: ['buyer', 'auto', 'admin'] },
  },
  { timestamps: true }
);

// Finds expired holds quickly.
OrderSchema.index({ paymentStatus: 1, stockReserved: 1, reservedUntil: 1 });
// Webhooks find the order by Payluk's escrow id.
// Couriers look orders up by tracking number (webhooks and tracking).
OrderSchema.index({ trackingNumber: 1 });
OrderSchema.index({ nuvionCollectionAccountId: 1 });
OrderSchema.index(
  { 'paymentAttempts.provider': 1, 'paymentAttempts.providerTransactionId': 1 },
  { unique: true, sparse: true, name: 'unique_provider_payment_transaction' }
);
// The auto-release job finds due Buyer-Protected orders quickly.
OrderSchema.index({ paymentStatus: 1, autoReleaseAt: 1 });

export default mongoose.model<IOrder>('Order', OrderSchema);
