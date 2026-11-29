import { Button, Modal, Stack, Text, TextInput, Textarea } from '@mantine/core';
import { useState, type ReactElement } from 'react';
import type { Run } from '#shared/contracts';
import { useApplication } from '@/shared/api';
import { useOperation, uploadedFile } from '@/shared/lib';
import { ErrorNotice } from '@/shared/ui';
import { t } from '@/shared/i18n';

const SaveDialog = (input: { run: Run; onClose(): void; onSaved(): void }): ReactElement => {
  const { client } = useApplication();
  const action = useOperation();
  const [name, setName] = useState('project-notes.md');
  const [text, setText] = useState('Source run: ' + input.run.id + '\nSource base: ' + input.run.base + '\nThese findings describe that checkout. Verify current source files before reuse.\n\n' + input.run.result);
  const save = async (): Promise<void> => {
    const result = await action.perform(async () => {
      const uploaded = await client.call('materials.upload', {
        projectId: input.run.projectId,
        name,
        contentBase64: await uploadedFile({
          file: new File([text], name, {
            type: 'text/markdown',
          }),
        }),
      });
      return { ok: uploaded.ok, error: uploaded.error };
    });
    if (result.ok) {
      input.onSaved();
      input.onClose();
    }
  };
  return (
    <Modal opened onClose={input.onClose} title={t('Save as project context')} size="lg">
      <Stack>
        <Text size="sm" c="dimmed">{t('Review and edit these notes. They will be available as a project material for future goals; they are a snapshot, not proof of current behavior.')}</Text>
        <TextInput label={t('Name')} value={name} onChange={(event) => setName(event.currentTarget.value)} />
        <Textarea label={t('Project notes')} value={text} onChange={(event) => setText(event.currentTarget.value)} autosize minRows={10} />
        <ErrorNotice error={action.error} />
        <Button loading={action.busy} disabled={!name.trim() || !text.trim()} onClick={() => void save()}>{t('Save context')}</Button>
      </Stack>
    </Modal>
  );
};

/** Reuses project materials for reviewed run results, without another notes store or API. */
export const SaveProjectContext = (input: { run: Run }): ReactElement | null => {
  const [opened, setOpened] = useState(false);
  const [saved, setSaved] = useState(false);
  if (input.run.status !== 'completed' || !input.run.result?.trim())
    return null;

  return (
    <>
      <Button variant="default" disabled={saved} onClick={() => setOpened(true)}>{t(saved ? 'Context saved' : 'Save as project context')}</Button>
      {opened && <SaveDialog run={input.run} onClose={() => setOpened(false)} onSaved={() => setSaved(true)} />}
    </>
  );
};
