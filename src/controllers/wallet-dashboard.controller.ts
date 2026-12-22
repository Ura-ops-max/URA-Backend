import { Request, Response } from 'express';
import { getAuthUserId } from '@/utils/request.utils';
import * as wallet from '@/services/wallet-dashboard.service';
import { sendError } from '@/controllers/payment.controller';
import { isFinancialFeatureEnabled } from '@/services/financial-flags.service';
import { getBankCodes } from '@/services/nuvion.service';

const ownerId = (req: Request, res: Response) => {
  const id = getAuthUserId(req);
  if (!id) res.status(401).json({ success: false, message: 'Unauthorized' });
  return id;
};

export const getNuvionDashboard = async (req: Request, res: Response) => {
  const id = ownerId(req, res);
  if (!id) return;
  try {
    return res.status(200).json({ success: true, ...(await wallet.dashboard(id)) });
  } catch (error) {
    return sendError(res, error, 'Could not load your URA Wallet.');
  }
};

export const getNuvionTransactions = async (req: Request, res: Response) => {
  const id = ownerId(req, res);
  if (!id) return;
  try {
    const type =
      req.query.type === 'inflow' || req.query.type === 'outflow' ? req.query.type : undefined;
    const data = await wallet.transactions(id, {
      limit: Math.min(100, Math.max(1, Number(req.query.limit) || 20)),
      ...(typeof req.query.cursor === 'string' ? { cursor: req.query.cursor } : {}),
      ...(type ? { type } : {}),
      ...(typeof req.query.paymentType === 'string' ? { paymentType: req.query.paymentType } : {}),
    });
    return res.status(200).json({ success: true, ...data });
  } catch (error) {
    return sendError(res, error, 'Could not load your transactions.');
  }
};

export const getNuvionCommissions = async (req: Request, res: Response) => {
  const id = ownerId(req, res);
  if (!id) return;
  try {
    return res
      .status(200)
      .json({ success: true, data: await wallet.commissions(id, Number(req.query.limit) || 50) });
  } catch (error) {
    return sendError(res, error, 'Could not load sales commission history.');
  }
};

export const getNuvionTransferFeeQuote = async (req: Request, res: Response) => {
  const id = ownerId(req, res);
  if (!id) return;
  try {
    return res.status(200).json({ success: true, data: await wallet.transferFeeQuote(id) });
  } catch (error) {
    return sendError(res, error, 'Could not load the transfer fee.');
  }
};

export const getNuvionStatement = async (req: Request, res: Response) => {
  const id = ownerId(req, res);
  if (!id) return;
  try {
    const number = (value: unknown) => (value === undefined ? undefined : Number(value));
    const data = await wallet.statement(id, {
      ...(number(req.query.year) !== undefined ? { year: number(req.query.year)! } : {}),
      ...(number(req.query.month) !== undefined ? { month: number(req.query.month)! } : {}),
      ...(typeof req.query.start_date === 'string' ? { startDate: req.query.start_date } : {}),
      ...(typeof req.query.end_date === 'string' ? { endDate: req.query.end_date } : {}),
      ...(typeof req.query.cursor === 'string' ? { cursor: req.query.cursor } : {}),
      includePending: req.query.include_pending === 'true',
    });
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="ura-wallet-statement-${data.account_currency}-${Date.now()}.json"`
    );
    res.setHeader('Cache-Control', 'private, no-store');
    return res.status(200).json(data);
  } catch (error) {
    return sendError(res, error, 'Could not download your statement.');
  }
};

export const getNuvionBeneficiaries = async (req: Request, res: Response) => {
  const id = ownerId(req, res);
  if (!id) return;
  try {
    return res.status(200).json({ success: true, data: await wallet.listBeneficiaries(id) });
  } catch (error) {
    return sendError(res, error, 'Could not load beneficiaries.');
  }
};

export const getNuvionBanks = async (req: Request, res: Response) => {
  const id = ownerId(req, res);
  if (!id) return;
  try {
    const banks = await getBankCodes('NG');
    return res.status(200).json({
      success: true,
      banks: banks.map(bank => ({ code: bank.bank_code || '', name: bank.bank_name })),
    });
  } catch (error) {
    return sendError(res, error, 'Could not load Nuvion bank codes.');
  }
};

export const createNuvionBankBeneficiary = async (req: Request, res: Response) => {
  const id = ownerId(req, res);
  if (!id) return;
  try {
    const data = await wallet.addBankBeneficiary(id, {
      accountName: String(req.body?.accountName || ''),
      accountNumber: String(req.body?.accountNumber || ''),
      bankCode: String(req.body?.bankCode || ''),
      bankName: String(req.body?.bankName || ''),
      confirmOwnership: req.body?.confirmOwnership === true,
      password: String(req.body?.password || ''),
      ...(req.body?.mfaCode ? { mfaCode: String(req.body.mfaCode) } : {}),
    });
    return res.status(201).json({ success: true, data });
  } catch (error) {
    return sendError(res, error, 'Could not verify this beneficiary.');
  }
};

export const createNuvionWithdrawal = async (req: Request, res: Response) => {
  if (!isFinancialFeatureEnabled('withdrawals'))
    return res.status(503).json({
      success: false,
      code: 'WITHDRAWALS_DISABLED',
      message: 'Withdrawals are currently unavailable.',
    });
  const id = ownerId(req, res);
  if (!id) return;
  try {
    const data = await wallet.withdraw(id, {
      beneficiaryId: String(req.body?.beneficiaryId || ''),
      amountMinor: Number(req.body?.amountMinor),
      password: String(req.body?.password || ''),
      ...(req.body?.mfaCode ? { mfaCode: String(req.body.mfaCode) } : {}),
      requestKey: String(req.get('Idempotency-Key') || ''),
      actionType: 'withdrawal',
    });
    return res.status(202).json({ success: true, data });
  } catch (error) {
    return sendError(res, error, 'Could not submit the withdrawal.');
  }
};

export const createNuvionTransfer = async (req: Request, res: Response) => {
  const id = ownerId(req, res);
  if (!id) return;
  if (!isFinancialFeatureEnabled('withdrawals'))
    return res.status(503).json({
      success: false,
      code: 'TRANSFERS_DISABLED',
      message: 'Wallet transfers are currently unavailable.',
    });
  try {
    const data = await wallet.withdraw(id, {
      beneficiaryId: String(req.body?.beneficiaryId || ''),
      amountMinor: Number(req.body?.amountMinor),
      password: String(req.body?.password || ''),
      ...(req.body?.mfaCode ? { mfaCode: String(req.body.mfaCode) } : {}),
      requestKey: String(req.get('Idempotency-Key') || ''),
      actionType: 'transfer',
    });
    return res.status(202).json({ success: true, data });
  } catch (error) {
    return sendError(res, error, 'Could not submit the transfer.');
  }
};

export const getNuvionReceipt = async (req: Request, res: Response) => {
  const id = ownerId(req, res);
  if (!id) return;
  try {
    return res
      .status(200)
      .json({ success: true, data: await wallet.receipt(id, String(req.params.transferId)) });
  } catch (error) {
    return sendError(res, error, 'Could not load this transaction receipt.');
  }
};

export const reconcileNuvionWithdrawal = async (req: Request, res: Response) => {
  const id = ownerId(req, res);
  if (!id) return;
  try {
    return res.status(200).json({
      success: true,
      data: await wallet.reconcileWithdrawal(id, String(req.params.withdrawalId)),
    });
  } catch (error) {
    return sendError(res, error, 'Could not check this withdrawal yet.');
  }
};

export const getInternationalCapabilities = async (req: Request, res: Response) => {
  const id = ownerId(req, res);
  if (!id) return;
  try {
    return res.status(200).json({ success: true, data: wallet.internationalCapabilities() });
  } catch (error) {
    return sendError(res, error, 'Could not load international transfer options.');
  }
};

export const getInternationalBeneficiaries = async (req: Request, res: Response) => {
  const id = ownerId(req, res);
  if (!id) return;
  try {
    return res
      .status(200)
      .json({ success: true, data: await wallet.internationalBeneficiaries(id) });
  } catch (error) {
    return sendError(res, error, 'Could not load international beneficiaries.');
  }
};

export const createInternationalBeneficiary = async (req: Request, res: Response) => {
  const id = ownerId(req, res);
  if (!id) return;
  try {
    const data = await wallet.addInternationalBeneficiary(id, {
      recipientName: String(req.body?.recipientName || ''),
      country: String(req.body?.country || ''),
      currency: String(req.body?.currency || ''),
      ...(req.body?.accountNumber ? { accountNumber: String(req.body.accountNumber) } : {}),
      ...(req.body?.bankName ? { bankName: String(req.body.bankName) } : {}),
      ...(req.body?.sortCode ? { sortCode: String(req.body.sortCode) } : {}),
      ...(req.body?.iban ? { iban: String(req.body.iban) } : {}),
      ...(req.body?.routingNumber ? { routingNumber: String(req.body.routingNumber) } : {}),
      ...(req.body?.accountType ? { accountType: String(req.body.accountType) } : {}),
      ...(req.body?.bankAddress && typeof req.body.bankAddress === 'object'
        ? {
            bankAddress: {
              line1: String(req.body.bankAddress.line1 || ''),
              city: String(req.body.bankAddress.city || ''),
              country: String(req.body.bankAddress.country || ''),
              ...(req.body.bankAddress.state ? { state: String(req.body.bankAddress.state) } : {}),
              ...(req.body.bankAddress.postalCode
                ? { postalCode: String(req.body.bankAddress.postalCode) }
                : {}),
            },
          }
        : {}),
      password: String(req.body?.password || ''),
      ...(req.body?.mfaCode ? { mfaCode: String(req.body.mfaCode) } : {}),
      confirmOwnership: req.body?.confirmOwnership === true,
    });
    return res.status(201).json({ success: true, data });
  } catch (error) {
    return sendError(res, error, 'Could not verify this international beneficiary.');
  }
};

export const createInternationalFXQuote = async (req: Request, res: Response) => {
  const id = ownerId(req, res);
  if (!id) return;
  try {
    return res.status(201).json({
      success: true,
      data: await wallet.createInternationalQuote(id, {
        beneficiaryId: String(req.body?.beneficiaryId || ''),
        amountMinor: Number(req.body?.amountMinor),
      }),
    });
  } catch (error) {
    return sendError(res, error, 'Could not retrieve an FX quote.');
  }
};

export const submitInternationalTransfer = async (req: Request, res: Response) => {
  const id = ownerId(req, res);
  if (!id) return;
  try {
    return res.status(202).json({
      success: true,
      data: await wallet.submitInternationalTransfer(id, {
        quoteId: String(req.body?.quoteId || ''),
        password: String(req.body?.password || ''),
        ...(req.body?.mfaCode ? { mfaCode: String(req.body.mfaCode) } : {}),
        requestKey: String(req.get('Idempotency-Key') || ''),
      }),
    });
  } catch (error) {
    return sendError(res, error, 'Could not submit this international transfer.');
  }
};

export const reconcileInternationalTransfer = async (req: Request, res: Response) => {
  const id = ownerId(req, res);
  if (!id) return;
  try {
    return res.status(200).json({
      success: true,
      data: await wallet.reconcileInternationalTransfer(id, String(req.params.transferId)),
    });
  } catch (error) {
    return sendError(res, error, 'Could not check this international transfer.');
  }
};
