import { Router } from 'express';
import { requireAuth } from '@/middleware/passport-auth';
import rateLimit from 'express-rate-limit';
import { uploadFinancialDocuments } from '@/middleware/upload';
import {
  connectMerchantBank,
  getFlutterwaveBanks,
  getMerchantPaymentSetup,
  recordPickupCollection,
  resolveMerchantBank,
  setPickupReservationAvailability,
} from '@/controllers/merchant-payment.controller';
import {
  acceptCommissionTerms,
  beginCompanyOnboarding,
  getCommissionReport,
  getStoreMerchantContext,
  listNuvionMerchantCategories,
  saveIndividualMerchantContext,
  submitCompanyOnboarding,
  uploadCompanyOnboardingDocuments,
} from '@/controllers/merchant-financial-context.controller';

const router = Router();
router.use(requireAuth);
const merchantSetupLimiter = rateLimit({
  windowMs: 60_000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
});
router.get('/payment-setup', getMerchantPaymentSetup);
router.get('/nuvion/business-categories', listNuvionMerchantCategories);
router.get('/stores/:businessId/financial-context', getStoreMerchantContext);
router.post('/stores/:businessId/commission-consent', merchantSetupLimiter, acceptCommissionTerms);
router.get('/stores/:businessId/commission-report', getCommissionReport);
router.put(
  '/stores/:businessId/nuvion/individual-business',
  merchantSetupLimiter,
  saveIndividualMerchantContext
);
router.post('/stores/:businessId/nuvion/company', merchantSetupLimiter, beginCompanyOnboarding);
router.post(
  '/stores/:businessId/nuvion/company/documents',
  merchantSetupLimiter,
  uploadFinancialDocuments.fields([
    { name: 'company_registration', maxCount: 1 },
    { name: 'incorporation', maxCount: 1 },
    { name: 'proof_of_business_address', maxCount: 1 },
    { name: 'beneficial_owner_identity', maxCount: 5 },
    { name: 'officer_identity', maxCount: 5 },
  ]),
  uploadCompanyOnboardingDocuments
);
router.post(
  '/stores/:businessId/nuvion/company/submit',
  merchantSetupLimiter,
  submitCompanyOnboarding
);
router.get('/flutterwave/banks', merchantSetupLimiter, getFlutterwaveBanks);
router.post(
  '/stores/:businessId/flutterwave/resolve-account',
  merchantSetupLimiter,
  resolveMerchantBank
);
router.post(
  '/stores/:businessId/flutterwave/connect-bank',
  merchantSetupLimiter,
  connectMerchantBank
);
router.put('/stores/:businessId/pickup-reservations', setPickupReservationAvailability);
router.post('/orders/:orderId/pickup-collection', recordPickupCollection);
export default router;
