import type { IngestJobStatus, IngestTraceStep } from '@gwen/shared';

export type IngestReporter = {
  jobId: string;
  report: (status: IngestJobStatus) => Promise<void>;
};

export class IngestTrace {
  readonly jobId: string;
  private readonly report: (status: IngestJobStatus) => Promise<void>;
  private readonly steps: IngestTraceStep[] = [];
  private lane: IngestJobStatus['lane'];
  private invoiceId?: string;
  private error?: string;
  private state: IngestJobStatus['state'] = 'active';

  constructor(reporter: IngestReporter) {
    this.jobId = reporter.jobId;
    this.report = reporter.report;
  }

  snapshot(): IngestJobStatus {
    const status: IngestJobStatus = {
      jobId: this.jobId,
      state: this.state,
      steps: this.steps.map((step) => ({ ...step })),
    };
    if (this.lane) status.lane = this.lane;
    if (this.invoiceId) status.invoiceId = this.invoiceId;
    if (this.error) status.error = this.error;
    return status;
  }

  setLane(lane: NonNullable<IngestJobStatus['lane']>): void {
    this.lane = lane;
  }

  setInvoiceId(invoiceId: string): void {
    this.invoiceId = invoiceId;
  }

  async fail(message: string): Promise<void> {
    this.state = 'failed';
    this.error = message;
    const running = this.steps.find((step) => step.status === 'running');
    if (running) {
      running.status = 'fail';
      running.detail = message;
    }
    await this.flush();
  }

  async complete(): Promise<void> {
    this.state = 'completed';
    await this.flush();
  }

  async run<T>(id: string, label: string, work: () => Promise<T>, detailOnPass?: (result: T) => string): Promise<T> {
    const started = performance.now();
    this.steps.push({ id, label, status: 'running', detail: '', durationMs: 0 });
    await this.flush();
    try {
      const result = await work();
      const step = this.steps[this.steps.length - 1];
      if (step) {
        step.status = 'pass';
        step.durationMs = Number((performance.now() - started).toFixed(1));
        step.detail = detailOnPass ? detailOnPass(result) : '';
      }
      await this.flush();
      return result;
    } catch (err) {
      const step = this.steps[this.steps.length - 1];
      const message = err instanceof Error ? err.message : String(err);
      if (step) {
        step.status = 'fail';
        step.durationMs = Number((performance.now() - started).toFixed(1));
        step.detail = message;
      }
      this.state = 'failed';
      this.error = message;
      await this.flush();
      throw err;
    }
  }

  private async flush(): Promise<void> {
    await this.report(this.snapshot());
  }
}

export function noopIngestReporter(jobId = 'local'): IngestReporter {
  return { jobId, report: async () => undefined };
}
