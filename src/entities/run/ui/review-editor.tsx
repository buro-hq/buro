import type { ReviewParticipant, ReviewSettings } from '#shared/contracts';
import { t } from '@/shared/i18n';
import { Button, Group, NumberInput, Paper, Select, Stack, Text, Textarea, TextInput } from '@mantine/core';
import type { ReactElement } from 'react';
import type { AvailableModel } from '../../../../agent/contracts/model.ts';

/** Controlled team settings, shared by application defaults and explicit run overrides. */
export interface ReviewEditorProps {
  value: ReviewSettings;
  /** Displays inherited fields without copying untouched defaults into explicit overrides. */
  defaults?: ReviewSettings;
  models: AvailableModel[];
  onChange(value: ReviewSettings): void;
}

/** Reviewer names and instructions are editable data, independent of execution roles. */
export const ReviewEditor = ({ value, defaults, models, onChange }: ReviewEditorProps): ReactElement => {
  const participants = value.participants ?? defaults?.participants ?? [];
  const rounds = value.maxRounds === undefined ? defaults?.maxRounds : value.maxRounds;
  const inspectionTurns = value.maxInspectionTurns === undefined ? defaults?.maxInspectionTurns : value.maxInspectionTurns;
  const reportTurns = value.maxReportTurns === undefined ? defaults?.maxReportTurns : value.maxReportTurns;
  const modelChoices = (modelId?: string | null): { value: string; label: string }[] => {
    const choices = models.map((model) => ({ value: model.id, label: model.name ?? model.id }));
    const hasOverride = modelId !== undefined && modelId !== null;
    const isAvailable = models.some((model) => model.id === modelId);
    if (hasOverride && !isAvailable)
      return [...choices, { value: modelId, label: modelId }];

    return choices;
  };
  const change = (index: number, changes: Partial<ReviewParticipant>): void => {
    onChange({
      ...value,
      participants: participants.map((participant, position) => position === index
        ? { ...participant, ...changes }
        : participant),
    });
  };
  return (
    <Stack>
      <Text size="sm" c="dimmed">
        {t('Independent sessions review the result. Findings return to the executor for corrections and another review.')}
      </Text>
      {participants.map((participant, index) => (
        <Paper withBorder p="md" key={index}>
          <Stack gap="sm">
            <TextInput
              label={t('Reviewer name')}
              value={participant.name}
              onChange={(event) => change(index, {
                name: event.currentTarget.value,
              })}
            />
            <Select
              label={t('Reviewer model')}
              placeholder={t('Same model as executor')}
              clearable
              value={participant.modelId ?? null}
              data={modelChoices(participant.modelId)}
              onChange={(modelId) => change(index, {
                modelId,
              })}
            />
            <Textarea
              label={t('Review focus')}
              value={participant.instructions}
              onChange={(event) => change(index, {
                instructions: event.currentTarget.value,
              })}
              autosize
              minRows={3}
            />
            <Button
              variant="subtle"
              color="red"
              onClick={() => onChange({
                ...value,
                participants: participants.filter((_, position) => position !== index),
              })}
            >
              {t('Remove reviewer')}
            </Button>
          </Stack>
        </Paper>
      ))}
      <Group>
        <Button
          variant="default"
          onClick={() => onChange({
            ...value,
            participants: [...participants, { name: t('Reviewer'), instructions: '' }],
          })}
        >
          {t('Add reviewer')}
        </Button>
      </Group>
      <NumberInput
        label={t('Inspection turns per reviewer')}
        description={t('Per round. Empty removes this stage limit; the shared work budget still applies.')}
        value={inspectionTurns ?? ''}
        allowDecimal={false}
        min={1}
        onChange={(turns) => onChange({
          ...value,
          maxInspectionTurns: typeof turns === 'number' ? turns : null,
        })}
      />
      <NumberInput
        label={t('Report turns per reviewer')}
        description={t('Per round. Empty removes this stage limit; the shared work budget still applies.')}
        value={reportTurns ?? ''}
        allowDecimal={false}
        min={1}
        onChange={(turns) => onChange({
          ...value,
          maxReportTurns: typeof turns === 'number' ? turns : null,
        })}
      />
      <NumberInput
        label={t('Maximum review rounds')}
        description={t('Optional. Leave empty to continue until there are no actionable findings.')}
        value={rounds ?? ''}
        allowDecimal={false}
        min={1}
        onChange={(rounds) => onChange({
          ...value,
          maxRounds: typeof rounds === 'number' ? rounds : null,
        })}
      />
    </Stack>
  );
};
