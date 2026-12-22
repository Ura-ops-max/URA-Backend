import { NuvionClient, NuvionError } from '@/services/nuvion-client';

const config = {
  environment: 'sandbox' as const,
  baseUrl: 'https://api.nuvion.dev',
  apiKey: 'sandbox-key-fixture',
  timeoutMs: 1000,
};

describe('NuvionClient', () => {
  it('sends server-side Bearer authentication and a correlation id, then unwraps the API envelope', async () => {
    const fetcher = jest
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ status: 'success', data: { account: { id: 'acct-1' } } }), {
          status: 200,
        })
      );
    const client = new NuvionClient(() => config, fetcher as any, jest.fn());

    await expect(
      client.request<{ account: { id: string } }>({ method: 'GET', path: '/accounts' })
    ).resolves.toEqual({ account: { id: 'acct-1' } });
    const [, init] = fetcher.mock.calls[0];
    expect(init.headers.Authorization).toBe('Bearer sandbox-key-fixture');
    expect(init.headers['x-correlation-id']).toEqual(expect.any(String));
    expect(String(fetcher.mock.calls[0][0])).toBe('https://api.nuvion.dev/accounts');
  });

  it('retries a failed GET once and keeps the same correlation id', async () => {
    const fetcher = jest
      .fn()
      .mockResolvedValueOnce(new Response('{}', { status: 503 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: { id: 'entity-1' } }), { status: 200 })
      );
    const client = new NuvionClient(() => config, fetcher as any, jest.fn());

    await expect(client.request({ method: 'GET', path: '/entities/entity-1' })).resolves.toEqual({
      id: 'entity-1',
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[0][1].headers['x-correlation-id']).toBe(
      fetcher.mock.calls[1][1].headers['x-correlation-id']
    );
  });

  it('does not retry non-idempotent operations and does not expose provider response bodies', async () => {
    const fetcher = jest
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ message: 'secret account 1234567890' }), { status: 503 })
      );
    const logger = jest.fn();
    const client = new NuvionClient(() => config, fetcher as any, logger);

    let thrown: unknown;
    try {
      await client.request({ method: 'POST', path: '/transfers', data: { amount: 500 } });
    } catch (error) {
      thrown = error;
    }
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(thrown).toBeInstanceOf(NuvionError);
    expect((thrown as Error).message).not.toContain('1234567890');
    expect(logger.mock.calls.join(' ')).not.toContain('1234567890');
  });

  it('rejects malformed provider response shapes', async () => {
    const fetcher = jest
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ data: 'unexpected' }), { status: 200 }));
    const client = new NuvionClient(() => config, fetcher as any, jest.fn());
    await expect(client.request({ method: 'GET', path: '/accounts' })).rejects.toBeInstanceOf(
      NuvionError
    );
  });

  it('rejects a base URL that belongs to the other environment before sending a request', async () => {
    const fetcher = jest.fn();
    const client = new NuvionClient(
      () => ({ ...config, baseUrl: 'https://api.nuvion.co' }),
      fetcher as any,
      jest.fn()
    );
    await expect(client.request({ method: 'GET', path: '/accounts' })).rejects.toThrow(
      'does not match'
    );
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('aborts requests that exceed the configured timeout', async () => {
    const fetcher = jest.fn(
      (_url: unknown, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        })
    );
    const client = new NuvionClient(() => ({ ...config, timeoutMs: 5 }), fetcher as any, jest.fn());
    await expect(client.request({ method: 'POST', path: '/transfers' })).rejects.toThrow(
      'timed out'
    );
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
