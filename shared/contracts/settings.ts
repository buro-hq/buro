import type { ReviewSettings } from './review.ts';

/** Application defaults are overridden explicitly by a run, without a configuration hierarchy. */
export interface ApplicationSettings {
  id: string;
  defaultModelId?: string;
  instructions: string;
  review?: ReviewSettings;
}
