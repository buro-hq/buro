import { Group, NumberInput, Stack, Text } from '@mantine/core';
import type { ReactElement } from 'react';
import type { WorkBudget } from '#shared/contracts';
import { t } from '@/i18n/index.ts';

/** The same explicit limits are editable before launch and before continuing saved work. */
export const BudgetEditor = (input: { value?: WorkBudget; onChange(value: WorkBudget | undefined): void }): ReactElement => {
  const update = (key: keyof WorkBudget, setting: string | number): void => {
    const budget = { ...input.value };
    if (typeof setting === 'number')
      budget[key] = setting;
    else
      delete budget[key];

    input.onChange(Object.keys(budget).length ? budget : undefined);
  };
  return (
    <Stack gap="xs">
      <Text size="sm">{t('Shared work budget')}</Text>
      <Text size="xs" c="dimmed">{t('Includes collaborators, retries and linked continuations. Dollar limits require token prices and a bounded transport.')}</Text>
      <Group grow>
        <NumberInput label={t('Maximum model attempts')} value={input.value?.maxRequests ?? ''} min={1} allowDecimal={false} onChange={(setting) => update('maxRequests', setting)} />
        <NumberInput label={t('Maximum estimated cost (USD)')} value={input.value?.maxCostUsd ?? ''} min={0.000001} decimalScale={6} onChange={(setting) => update('maxCostUsd', setting)} />
      </Group>
    </Stack>
  );
};
