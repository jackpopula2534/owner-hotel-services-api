import { LineTextHookRegistry } from './line-text-hooks';

describe('LineTextHookRegistry', () => {
  it('returns the first non-null reply and skips a failing hook', async () => {
    const registry = new LineTextHookRegistry();
    registry.register(async () => {
      throw new Error('boom');
    });
    registry.register(async () => null);
    registry.register(async (tenantId, userId, text) => `${tenantId}:${userId}:${text}`);
    registry.register(async () => 'never');
    await expect(registry.run('t1', 'U1', 'hi')).resolves.toBe('t1:U1:hi');
  });

  it('lets the message flow on when no hook answers', async () => {
    await expect(new LineTextHookRegistry().run('t1', 'U1', 'hi')).resolves.toBeNull();
  });
});
