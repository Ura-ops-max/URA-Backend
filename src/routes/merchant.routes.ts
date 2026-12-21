import { Router } from 'express';
import { requireAuth } from '@/middleware/passport-auth';
import { connectMerchantBank, getFlutterwaveBanks, getMerchantPaymentSetup, recordPickupCollection, resolveMerchantBank, setPickupReservationAvailability } from '@/controllers/merchant-payment.controller';

const router = Router();
router.use(requireAuth);
router.get('/payment-setup', getMerchantPaymentSetup);
router.get('/flutterwave/banks', getFlutterwaveBanks);
router.post('/stores/:businessId/flutterwave/resolve-account', resolveMerchantBank);
router.post('/stores/:businessId/flutterwave/connect-bank', connectMerchantBank);
router.put('/stores/:businessId/pickup-reservations', setPickupReservationAvailability);
router.post('/orders/:orderId/pickup-collection', recordPickupCollection);
export default router;
