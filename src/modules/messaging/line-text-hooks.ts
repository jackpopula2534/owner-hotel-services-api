import { Injectable, Logger } from '@nestjs/common';

/**
 * A feature that wants to answer certain LINE texts before the auto-reply runs
 * (e.g. the rental module's "เชื่อมหอพัก <code>" account linking). Returns the
 * reply to send, or null to let the message flow on as usual.
 */
export type LineTextHook = (
  tenantId: string,
  lineUserId: string,
  text: string,
) => Promise<string | null>;

/**
 * Lets other modules plug into LINE inbound text without MessagingModule
 * importing them (which would be circular). Hooks run in registration order;
 * the first non-null reply wins.
 */
@Injectable()
export class LineTextHookRegistry {
  private readonly logger = new Logger(LineTextHookRegistry.name);
  private readonly hooks: LineTextHook[] = [];

  register(hook: LineTextHook): void {
    this.hooks.push(hook);
  }

  async run(tenantId: string, lineUserId: string, text: string): Promise<string | null> {
    for (const hook of this.hooks) {
      try {
        const reply = await hook(tenantId, lineUserId, text);
        if (reply) return reply;
      } catch (err) {
        this.logger.error(
          `LINE text hook failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    return null;
  }
}
