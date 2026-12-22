import { calculateCommercialCommissionKobo } from '@/utils/money';
import {
  commissionCanSubmit,
  commissionTransferMatchesSnapshot,
} from '@/services/commission.service';
import type { NuvionTransfer } from '@/services/nuvion.service';

describe('commercial commission safety', () => {
  it('calculates 1.5% in integer kobo with the specified rounding', () => {
    expect(calculateCommercialCommissionKobo(1_000_000, 150)).toBe(15_000);
    expect(calculateCommercialCommissionKobo(101, 150)).toBe(2);
    expect(calculateCommercialCommissionKobo(1, 150)).toBe(0);
  });

  it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, NaN, Infinity])(
    'rejects unsafe or non-positive gross kobo: %s',
    amount => {
      expect(() => calculateCommercialCommissionKobo(amount, 150)).toThrow();
    }
  );

  it('submits only before the first provider transfer request', () => {
    expect(commissionCanSubmit('queued')).toBe(true);
    expect(commissionCanSubmit('review')).toBe(true);
    expect(commissionCanSubmit('review', new Date())).toBe(false);
    expect(commissionCanSubmit('sending', new Date())).toBe(false);
    expect(commissionCanSubmit('pending')).toBe(false);
  });

  it('requires the verified transfer to match the immutable child entity, account, amount, rail and destination', () => {
    const transfer: NuvionTransfer = {
      id: 'tx-1',
      unique_reference: 'ura-fee-order-1',
      entity_id: 'merchant-entity',
      account_id: 'merchant-account',
      amount: 15_000,
      currency: 'NGN',
      type: 'outflow',
      status: 'successful',
      payment_type: 'book-transfer',
      counterparty_id: 'ura-counterparty',
      payment_detail_id: 'ura-payment-detail',
      applicable_fee: 0,
      created: 1,
      updated: 1,
    };
    const commission = {
      reference: 'ura-fee-order-1',
      merchantEntityId: 'merchant-entity',
      merchantAccountId: 'merchant-account',
      amountMinor: 15_000,
    };
    const destination = {
      counterpartyId: 'ura-counterparty',
      paymentDetailId: 'ura-payment-detail',
    };
    expect(commissionTransferMatchesSnapshot(transfer, commission, destination)).toBe(true);
    expect(
      commissionTransferMatchesSnapshot({ ...transfer, amount: 14_999 }, commission, destination)
    ).toBe(false);
    expect(
      commissionTransferMatchesSnapshot(
        { ...transfer, entity_id: 'other-entity' },
        commission,
        destination
      )
    ).toBe(false);
    expect(
      commissionTransferMatchesSnapshot(
        { ...transfer, payment_type: 'bank-transfer' },
        commission,
        destination
      )
    ).toBe(false);
    expect(
      commissionTransferMatchesSnapshot(
        { ...transfer, payment_detail_id: 'other-destination' },
        commission,
        destination
      )
    ).toBe(false);
  });
});
