export class PlanSourceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PlanSourceError';
  }
}
