import type { WorkBudget } from '#shared/contracts';
import { t } from '@/shared/i18n';
import { Group, NumberInput, Stack, Text } from '@mantine/core';
import { useState, type ReactElement } from 'react';

/** The same explicit limits are editable before launch and before continuing saved work. */
export const BudgetEditor = (input: { value?: WorkBudget; onChange(value: WorkBudget | undefined): void }): ReactElement => {
  const [draft, setDraft] = useState<{ key: keyof WorkBudget; value: string | number }>();
  const value = (key: keyof WorkBudget): string | number => draft?.key === key ? draft.value : input.value?.[key] ?? '';
  const update = (key: keyof WorkBudget, setting: string | number): void => {
    setDraft({
      key,
      value: setting,
    });
    const numeric = Number(setting);
    if (setting !== '' && (!Number.isFinite(numeric) || numeric <= 0 || (key === 'maxRequests' && !Number.isSafeInteger(numeric))))
      return;

    const budget = { ...input.value };
    if (setting !== '')
      budget[key] = numeric;
    else
      delete budget[key];

    input.onChange(Object.keys(budget).length ? budget : undefined);
  };
  return (
    <Stack gap="xs">
      <Text size="sm">{t('Shared work budget')}</Text>
      <Text size="xs" c="dimmed">{t('Includes collaborators, retries and linked continuations. Dollar limits require token prices and a bounded transport.')}</Text>
      <Group grow>
        <NumberInput label={t('Maximum model attempts')} value={value('maxRequests')} onBlur={() => setDraft(undefined)} min={1} allowDecimal={false} onChange={(setting) => update('maxRequests', setting)} />
        <NumberInput label={t('Maximum estimated cost (USD)')} value={value('maxCostUsd')} onBlur={() => setDraft(undefined)} min={0.000001} decimalScale={6} onChange={(setting) => update('maxCostUsd', setting)} />
      </Group>
    </Stack>
  );
};
