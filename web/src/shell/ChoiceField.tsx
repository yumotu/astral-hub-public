import { useId, useLayoutEffect, useRef } from 'react';
import { ChevronDown } from 'lucide-react';
import type { Choice } from './choice-search';
import { ChoiceSearch } from './ChoiceSearch';
import './choice-field.css';

type Props = {
  label: string;
  name?: string;
  required?: boolean;
  confirmation?: string;
  options: readonly Choice[];
  value: string;
  disabled?: boolean;
  unavailable?: string;
  searchable?: boolean | string;
  onChoose: (value: string) => void;
};

// A controlled native select. Preserve an unavailable ID as a disabled option
// so the DOM can never display a different target from the one in state.
export function ChoiceField({
  label,
  name,
  required,
  confirmation,
  options,
  value,
  disabled,
  unavailable,
  searchable,
  onChoose,
}: Props) {
  const id = useId();
  const field = useRef<HTMLDivElement>(null);
  const chosen = useRef<string | null>(null);
  function choose(next: string) {
    chosen.current = next === value ? null : next;
    onChoose(next);
  }
  // Reveal the actual result, including the expanded ID, after the update.
  // Catalog refreshes and initial rendering must not move a drawer.
  useLayoutEffect(() => {
    if (chosen.current === value && field.current?.contains(document.activeElement))
      field.current.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    chosen.current = null;
  }, [value]);
  const selected = options.find((item) => item.value === value);
  const invalid = !selected || (selected.disabled && !!value);
  const locked = disabled || !options.some((item) => !item.disabled);
  const details = !selected
    ? unavailable
    : confirmation && value
      ? confirmation
      : searchable && (selected.label.length > 10 || selected.label.includes('编号 '))
        ? selected.label
        : undefined;
  return (
    <div className="choice-field" ref={field}>
      <label htmlFor={id}>{label}</label>
      <div className="choice-field-row">
        <span className="choice-native">
          <select
            id={id}
            name={name}
            required={required}
            value={value}
            disabled={locked}
            aria-invalid={invalid || undefined}
            aria-describedby={details ? id + '-text' : undefined}
            onChange={(event) => {
              const item = options.find((item) => item.value === event.currentTarget.value);
              if (item && !item.disabled && !locked) choose(item.value);
            }}
          >
            {!selected && (
              <option disabled value={value}>
                {unavailable || '原选择不可用'}
              </option>
            )}
            {options.map((item) => (
              <option key={item.value} value={item.value} disabled={item.disabled}>
                {item.label}
              </option>
            ))}
          </select>
          <ChevronDown size={16} strokeWidth={1.75} aria-hidden />
        </span>
        {searchable && (
          <ChoiceSearch
            label={typeof searchable === 'string' ? searchable : label}
            value={value}
            options={options.filter((item) => item.value !== '')}
            onChoose={choose}
            disabled={locked}
          />
        )}
      </div>
      {details && (
        <small id={id + '-text'} role={confirmation ? 'status' : undefined}>
          {details}
        </small>
      )}
    </div>
  );
}
