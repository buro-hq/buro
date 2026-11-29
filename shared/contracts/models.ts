/** Public transport metadata contains configuration schema, never credentials or executable code. */
export interface ModelTransportInfo {
  id: string;
  name: string;
  optionsSchema?: Record<string, unknown>;
}
