import { ClientSession } from 'mongoose';
import { WalletProfile } from '@/models/wallet-profile-model';

/** One idempotent user profile. This never creates a provider account or funds. */
export async function ensureWalletProfile(userId: string, session?: ClientSession, nuvionAccountId?: string) {
  const query = WalletProfile.findOne({ owner: userId }).select('+nuvionAccountId');
  if (session) query.session(session);
  let profile = await query;
  if (profile) {
    if (nuvionAccountId && profile.nuvionAccountId && profile.nuvionAccountId !== nuvionAccountId) {
      profile.status = 'action_needed';
      await profile.save(session ? { session } : undefined);
      return profile;
    }
    if (nuvionAccountId && !profile.nuvionAccountId) {
      profile.nuvionAccountId = nuvionAccountId;
      profile.status = 'setup_required';
      await profile.save(session ? { session } : undefined);
    }
    return profile;
  }

  try {
    const [created] = await WalletProfile.create([{
      owner: userId,
      currency: 'NGN',
      status: nuvionAccountId ? 'setup_required' : 'inactive',
      ...(nuvionAccountId ? { nuvionAccountId } : {}),
    }], session ? { session } : {});
    return created;
  } catch (error: any) {
    if (error?.code !== 11000) throw error;
    const retry = WalletProfile.findOne({ owner: userId }).select('+nuvionAccountId');
    if (session) retry.session(session);
    return retry;
  }
}
