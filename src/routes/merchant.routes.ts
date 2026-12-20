import { Router } from 'express';
import { requireAuth } from '@/middleware/passport-auth';
import { getMerchantPaymentSetup, recordPickupCollection, setPickupReservationAvailability } from '@/controllers/merchant-payment.controller';

const router = Router();
router.use(requireAuth);
router.get('/payment-setup', getMerchantPaymentSetup);
router.put('/stores/:businessId/pickup-reservations', setPickupReservationAvailability);
router.post('/orders/:orderId/pickup-collection', recordPickupCollection);
export default router;
