export interface Scenario<Outcome extends string> {
  readonly id: string;
  run(): Promise<Outcome>;
}
