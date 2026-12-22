import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import {
  createPublicOrder,
  createPublicPaymentAttempt,
  cancelPublicReservation,
  publicCheckoutCapabilities,
  publicOrderStatus,
} from '@/controllers/public-checkout.controller';
import { optionalProtect } from '@/middleware/passport-auth';

const router = Router();
const checkoutLimiter = rateLimit({
  windowMs: 10 * 60_000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
});
const statusLimiter = rateLimit({
  windowMs: 60_000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
});

router.post('/stores/:slug/orders', optionalProtect, checkoutLimiter, createPublicOrder);
router.get('/stores/:slug/checkout-capabilities', statusLimiter, publicCheckoutCapabilities);
router.get('/orders/:id/status', optionalProtect, statusLimiter, publicOrderStatus);
router.post(
  '/orders/:id/payment-attempts',
  optionalProtect,
  checkoutLimiter,
  createPublicPaymentAttempt
);
router.post(
  '/orders/:id/cancel-reservation',
  optionalProtect,
  statusLimiter,
  cancelPublicReservation
);

export default router;
