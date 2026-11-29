import type { Notifications } from '#modules/events';
import type { RecordStore } from '#modules/storage';
import type { ApplicationSettings } from '#shared/contracts';
import { defaultInstructions, defaultReviewSettings } from './defaults.ts';
import type { Settings } from './settings.ts';

/** Owns application-wide defaults. */
export class SettingsService implements Settings {
  private store: RecordStore<ApplicationSettings>;
  private events: Notifications;

  /** Connects application settings storage and notifications. */
  constructor(input: { store: RecordStore<ApplicationSettings>; events: Notifications }) {
    this.store = input.store;
    this.events = input.events;
  }

  /** Reads initial values without creating a fake project or connection. */
  async get(): Promise<ApplicationSettings> {
    const saved = await this.store.get('application');
    return {
      id: 'application',
      instructions: defaultInstructions,
      ...saved,
      review: structuredClone({
        ...defaultReviewSettings,
        ...saved?.review,
      }),
    };
  }

  /** Stores changes without changing unrelated defaults. */
  async update(input: Partial<Omit<ApplicationSettings, 'id'>>): Promise<ApplicationSettings> {
    const settings = (await this.store.patch({
      id: 'application',
      initial: await this.get(),
      changes: input,
    }))!;
    this.events.publish({
      type: 'settings.updated',
      data: settings,
    });
    return settings;
  }
}
