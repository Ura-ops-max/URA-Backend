import { Request, Response } from 'express';
import { getAuthUserId } from '@/utils/request.utils';
import {
  activateIndividualWallet,
  IndividualWalletInput,
  publicStatus,
  submitIndividualWalletVerification,
  uploadIndividualWalletDocuments,
  WalletOnboardingError,
} from '@/services/wallet-onboarding.service';
import { NuvionError } from '@/services/nuvion.service';

function ownerId(req: Request, res: Response): string | undefined {
  const id = getAuthUserId(req);
  if (!id) res.status(401).json({ success: false, message: 'Unauthorized' });
  return id || undefined;
}

function sendFailure(res: Response, error: unknown) {
  if (error instanceof WalletOnboardingError) {
    return res
      .status(error.statusCode)
      .json({ success: false, code: error.code, message: error.message });
  }
  if (error instanceof NuvionError) {
    return res.status(error.code === 'BAD_REQUEST' ? 422 : 502).json({
      success: false,
      code: error.code === 'BAD_REQUEST' ? 'NUVION_REJECTED' : 'NUVION_UNAVAILABLE',
      message:
        error.code === 'BAD_REQUEST'
          ? error.message
          : 'Nuvion could not complete wallet setup. Refresh status before retrying.',
    });
  }
  return res.status(500).json({
    success: false,
    code: 'WALLET_ONBOARDING_ERROR',
    message: 'Could not update wallet setup.',
  });
}

export async function getWalletOnboarding(req: Request, res: Response) {
  const owner = ownerId(req, res);
  if (!owner) return;
  try {
    return res.status(200).json({ success: true, ...(await publicStatus(owner)) });
  } catch (error) {
    return sendFailure(res, error);
  }
}

export async function activateWallet(req: Request, res: Response) {
  const owner = ownerId(req, res);
  if (!owner) return;
  try {
    return res.status(200).json({
      success: true,
      ...(await activateIndividualWallet(owner, req.body as IndividualWalletInput)),
    });
  } catch (error) {
    return sendFailure(res, error);
  }
}

export async function uploadWalletDocuments(req: Request, res: Response) {
  const owner = ownerId(req, res);
  if (!owner) return;
  const files = req.files as Record<string, Express.Multer.File[]> | undefined;
  try {
    return res.status(200).json({
      success: true,
      ...(await uploadIndividualWalletDocuments(owner, {
        identity: files?.identity?.[0],
        identityBack: files?.identityBack?.[0],
        proofOfAddress: files?.proofOfAddress?.[0],
      })),
    });
  } catch (error) {
    return sendFailure(res, error);
  }
}

export async function submitWalletVerification(req: Request, res: Response) {
  const owner = ownerId(req, res);
  if (!owner) return;
  try {
    return res
      .status(200)
      .json({ success: true, ...(await submitIndividualWalletVerification(owner)) });
  } catch (error) {
    return sendFailure(res, error);
  }
}
