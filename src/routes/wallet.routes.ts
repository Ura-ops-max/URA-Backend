import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { requireAuth } from '@/middleware/passport-auth';
import { uploadMemory } from '@/middleware/upload';
import {
  activateWallet,
  getWalletOnboarding,
  submitWalletVerification,
  uploadWalletDocuments,
} from '@/controllers/wallet-onboarding.controller';
import {
  confirmWithdrawal,
  getActivity,
  getBanks,
  getHeld,
  getWallet,
  startWithdrawal,
  verifyAccount,
} from '@/controllers/payment.controller';
import {
  createNuvionBankBeneficiary,
  createNuvionWithdrawal,
  createNuvionTransfer,
  getNuvionBeneficiaries,
  getNuvionBanks,
  getNuvionCommissions,
  getNuvionDashboard,
  getNuvionReceipt,
  reconcileNuvionWithdrawal,
  getNuvionStatement,
  getNuvionTransactions,
  getNuvionTransferFeeQuote,
  createInternationalBeneficiary,
  createInternationalFXQuote,
  getInternationalBeneficiaries,
  getInternationalCapabilities,
  reconcileInternationalTransfer,
  submitInternationalTransfer,
} from '@/controllers/wallet-dashboard.controller';

// The user's Payluk wallet, through URA's backend (the browser never calls Payluk).
const router = Router();
router.use(requireAuth);

// Money-moving and lookup calls: a modest per-user/IP cap.
const walletWriteLimiter = rateLimit({
  windowMs: 60_000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
});

router.get('/', getWallet); // GET  /wallet               balance
router.get('/activity', getActivity); // GET  /wallet/activity  money rows with names
router.get('/held', getHeld); // GET  /wallet/held  orders holding Buyer-Protected money
router.get('/banks', getBanks); // GET  /wallet/banks
router.get('/onboarding', getWalletOnboarding);
router.post('/onboarding/activate', walletWriteLimiter, activateWallet);
router.post(
  '/onboarding/documents',
  walletWriteLimiter,
  uploadMemory.fields([
    { name: 'identity', maxCount: 1 },
    { name: 'identityBack', maxCount: 1 },
    { name: 'proofOfAddress', maxCount: 1 },
  ]),
  uploadWalletDocuments
);
router.post('/onboarding/submit', walletWriteLimiter, submitWalletVerification);
router.post('/verify-account', walletWriteLimiter, verifyAccount); // POST /wallet/verify-account
router.post('/withdraw', walletWriteLimiter, startWithdrawal); // POST /wallet/withdraw (step 1)
router.post('/withdraw/confirm', walletWriteLimiter, confirmWithdrawal); // POST /wallet/withdraw/confirm (step 2, OTP)

// Nuvion wallet dashboard. All handlers derive the financial account from the
// authenticated owner and never accept a provider account ID from the client.
router.get('/nuvion', getNuvionDashboard);
router.get('/nuvion/transactions', getNuvionTransactions);
router.get('/nuvion/commissions', getNuvionCommissions);
router.get('/nuvion/transfer-fee', getNuvionTransferFeeQuote);
router.get('/nuvion/statements', getNuvionStatement);
router.get('/nuvion/beneficiaries', getNuvionBeneficiaries);
router.get('/nuvion/banks', getNuvionBanks);
router.post('/nuvion/beneficiaries/bank', walletWriteLimiter, createNuvionBankBeneficiary);
router.post('/nuvion/withdrawals', walletWriteLimiter, createNuvionWithdrawal);
router.post('/nuvion/transfers', walletWriteLimiter, createNuvionTransfer);
router.get('/nuvion/transactions/:transferId/receipt', getNuvionReceipt);
router.get('/nuvion/withdrawals/:withdrawalId', reconcileNuvionWithdrawal);
router.get('/nuvion/international/capabilities', getInternationalCapabilities);
router.get('/nuvion/international/beneficiaries', getInternationalBeneficiaries);
router.post(
  '/nuvion/international/beneficiaries',
  walletWriteLimiter,
  createInternationalBeneficiary
);
router.post('/nuvion/international/quotes', walletWriteLimiter, createInternationalFXQuote);
router.post('/nuvion/international/transfers', walletWriteLimiter, submitInternationalTransfer);
router.get('/nuvion/international/transfers/:transferId', reconcileInternationalTransfer);

export default router;
