import { Request, Response } from 'express';
import { getAuthUserId } from '@/utils/request.utils';
import { isAdminUser } from '@/utils/admin.utils';
import { NuvionError } from '@/services/nuvion.service';
import {
  approveIndividualMerchantSales,
  businessCategoryOptions,
  configureIndividualMerchantContext,
  getStoreMerchantFinancialContext,
  MerchantFinancialContextError,
  startCompanyOnboarding,
  submitCompanyVerification,
  uploadCompanyDocuments,
} from '@/services/merchant-financial-context.service';
import {
  acceptMerchantCommissionTerms,
  commissionReport,
  CommissionError,
} from '@/services/commission.service';

const actorId = (req: Request) => String(getAuthUserId(req) || '');

function failure(res: Response, error: unknown) {
  if (error instanceof CommissionError)
    return res
      .status(error.statusCode)
      .json({ success: false, code: error.code, message: error.message });
  if (error instanceof MerchantFinancialContextError)
    return res
      .status(error.statusCode)
      .json({ success: false, code: error.code, message: error.message });
  if (error instanceof NuvionError)
    return res.status(error.status === 400 || error.status === 422 ? 422 : 502).json({
      success: false,
      code: error.status === 400 || error.status === 422 ? 'NUVION_REJECTED' : 'NUVION_UNAVAILABLE',
      message:
        error.status === 400 || error.status === 422
          ? error.message
          : 'Nuvion could not update merchant setup. Refresh and check status before retrying.',
    });
  return res.status(500).json({
    success: false,
    code: 'MERCHANT_SETUP_ERROR',
    message: 'Could not update merchant payment setup.',
  });
}

export async function acceptCommissionTerms(req: Request, res: Response) {
  try {
    return res.status(200).json({
      success: true,
      ...(await acceptMerchantCommissionTerms(
        actorId(req),
        String(req.params.businessId),
        req.body?.accepted
      )),
    });
  } catch (error) {
    return failure(res, error);
  }
}

export async function getCommissionReport(req: Request, res: Response) {
  try {
    return res.status(200).json({
      success: true,
      report: await commissionReport(actorId(req), String(req.params.businessId)),
    });
  } catch (error) {
    return failure(res, error);
  }
}

export async function listNuvionMerchantCategories(req: Request, res: Response) {
  try {
    return res.status(200).json({
      success: true,
      categories: await businessCategoryOptions(
        req.query.parentCode ? String(req.query.parentCode) : undefined
      ),
    });
  } catch (error) {
    return failure(res, error);
  }
}

export async function getStoreMerchantContext(req: Request, res: Response) {
  try {
    return res.status(200).json({
      success: true,
      ...(await getStoreMerchantFinancialContext(actorId(req), String(req.params.businessId))),
    });
  } catch (error) {
    return failure(res, error);
  }
}

export async function saveIndividualMerchantContext(req: Request, res: Response) {
  try {
    return res.status(200).json({
      success: true,
      ...(await configureIndividualMerchantContext(
        actorId(req),
        String(req.params.businessId),
        req.body
      )),
    });
  } catch (error) {
    return failure(res, error);
  }
}

export async function beginCompanyOnboarding(req: Request, res: Response) {
  try {
    return res.status(202).json({
      success: true,
      ...(await startCompanyOnboarding(actorId(req), String(req.params.businessId), req.body)),
    });
  } catch (error) {
    return failure(res, error);
  }
}

export async function uploadCompanyOnboardingDocuments(req: Request, res: Response) {
  try {
    const files = req.files as Record<string, Express.Multer.File[]> | undefined;
    const keyFields = [
      'company_registration',
      'incorporation',
      'proof_of_business_address',
      'beneficial_owner_identity',
      'officer_identity',
    ];
    const uploads = keyFields.flatMap(key =>
      (files?.[key] || []).map((file, index) => ({
        key: index === 0 ? key : `${key}_${index + 1}`,
        file,
      }))
    );
    return res.status(200).json({
      success: true,
      ...(await uploadCompanyDocuments(actorId(req), String(req.params.businessId), uploads)),
    });
  } catch (error) {
    return failure(res, error);
  }
}

export async function submitCompanyOnboarding(req: Request, res: Response) {
  try {
    return res.status(200).json({
      success: true,
      ...(await submitCompanyVerification(actorId(req), String(req.params.businessId))),
    });
  } catch (error) {
    return failure(res, error);
  }
}

export async function approveIndividualMerchantRoute(req: Request, res: Response) {
  const userId = actorId(req);
  if (!(await isAdminUser(userId)))
    return res.status(403).json({ success: false, message: 'Admins only.' });
  try {
    const result = await approveIndividualMerchantSales({
      businessId: String(req.params.businessId),
      reviewerId: userId,
      evidence: String(req.body?.providerEligibilityReference || ''),
    });
    return res.status(200).json({ success: true, ...result });
  } catch (error) {
    return failure(res, error);
  }
}
