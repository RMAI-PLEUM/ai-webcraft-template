export type ManualGrantPhase = 'idle' | 'pending' | 'failed' | 'succeeded';
export type ManualGrantInput = {
  courseId: string;
  expiresAt: string | null;
  reason: string;
  startsAt?: string;
  userId: string;
};
export type ManualGrantReceipt = { created: boolean; id: string };

export class ManualGrantError extends Error {
  constructor(readonly status?: number) {
    super('MANUAL_GRANT_NOT_CONFIRMED');
    this.name = 'ManualGrantError';
  }
}

// One explicit UI intent owns one immutable request/source ID. This is not an access grant.
// It uses the existing server idempotency key, without changing independent-grant semantics.
export class ManualGrantAttempt {
  private phase: ManualGrantPhase = 'idle';
  private request: (ManualGrantInput & { sourceId: string }) | null = null;

  constructor(private readonly newSourceId: () => string = () => crypto.randomUUID()) {}

  getPhase(): ManualGrantPhase {
    return this.phase;
  }

  startNewIntent(): boolean {
    if (this.phase === 'pending') return false;
    this.request = null;
    this.phase = 'idle';
    return true;
  }

  async submit(input: ManualGrantInput): Promise<ManualGrantReceipt | null> {
    if (this.phase === 'pending' || this.phase === 'succeeded') return null;
    this.request ??= { ...input, sourceId: this.newSourceId() };
    // Synchronous guard prevents another event before React renders its disabled state.
    this.phase = 'pending';
    try {
      const response = await fetch('/api/admin/entitlements/manual', {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(this.request),
        signal: AbortSignal.timeout(20_000),
      });
      if (!response.ok) throw new ManualGrantError(response.status);
      const receipt = (await response.json()) as ManualGrantReceipt | null;
      if (
        !receipt ||
        typeof receipt.id !== 'string' ||
        receipt.id.length < 1 ||
        typeof receipt.created !== 'boolean'
      )
        throw new ManualGrantError();
      this.phase = 'succeeded';
      return { created: receipt.created, id: receipt.id };
    } catch (error) {
      this.phase = 'failed';
      // Keep the original payload and source ID after an uncertain network/response failure.
      throw error instanceof ManualGrantError ? error : new ManualGrantError();
    }
  }
}

export function manualGrantErrorMessage(error: unknown): string {
  if (error instanceof ManualGrantError && [401, 403].includes(error.status ?? 0))
    return 'ยังเพิ่มสิทธิ์ไม่ได้ โปรดตรวจบัญชีผู้ดูแลและยืนยันตัวตนล่าสุด แล้วลองคำขอเดิมอีกครั้ง';
  if (error instanceof ManualGrantError && error.status === 429)
    return 'มีคำขอมากเกินไป กรุณารอสักครู่ แล้วลองคำขอเดิมอีกครั้ง';
  return 'ยังยืนยันผลการเพิ่มสิทธิ์ไม่ได้ ให้โหลด access summary ก่อนเริ่มรายการใหม่ หรือลองคำขอเดิมอีกครั้ง';
}
