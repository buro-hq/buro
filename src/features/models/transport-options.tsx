import { Checkbox, JsonInput, Stack } from '@mantine/core';
import type { ReactElement } from 'react';
import { t } from '../../i18n/index.ts';

/** Renders declared boolean settings, with JSON input for arbitrary extension settings. */
export const TransportOptions = (input: {
  schema?: Record<string, unknown>;
  value: string;
  onChange(value: string): void;
}): ReactElement | null => {
  const { schema, value, onChange } = input;
  if (!schema)
    return null;

  const properties = schema.properties as Record<string, { type?: string; description?: string; default?: boolean }> | undefined;
  const fields = Object.entries(properties ?? {});
  if (!fields.length || !fields.every(([, field]) => field.type === 'boolean'))
    return <JsonInput label={t('Provider options')} value={value} onChange={onChange} formatOnBlur autosize minRows={3} />;

  const options = JSON.parse(value) as Record<string, unknown>;
  return (
    <Stack>
      {fields.map(([key, field]) => (
        <Checkbox
          key={key}
          label={t(field.description ?? key)}
          checked={(options[key] ?? field.default) === true}
          onChange={(event) => onChange(JSON.stringify({
            ...options,
            [key]: event.currentTarget.checked,
          }))}
        />
      ))}
    </Stack>
  );
};
