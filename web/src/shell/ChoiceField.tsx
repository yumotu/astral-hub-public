import { useId } from 'react';
import { ChevronDown } from 'lucide-react';
import type { Choice } from './choice-search';
import { ChoiceSearch } from './ChoiceSearch';
import './choice-field.css';

type Props = {
  label: string;
  options: readonly Choice[];
  value: string;
  disabled?: boolean;
  unavailable?: string;
  searchable?: boolean;
  onChoose: (value: string) => void;
};

// A controlled native select. Preserve an unavailable ID as a disabled option
// so the DOM can never display a different target from the one in state.
export function ChoiceField({
  label,
  options,
  value,
  disabled,
  unavailable,
  searchable,
  onChoose,
}: Props) {
  const id = useId();
  const selected = options.find((item) => item.value === value);
  const invalid = !selected || selected.disabled;
  const locked = disabled || !options.some((item) => !item.disabled);
  const details =
    searchable && selected && (selected.label.length > 10 || selected.label.includes('编号 '));
  return (
    <div className="choice-field">
      <label htmlFor={id}>{label}</label>
      <div className="choice-field-row">
        <span className="choice-native">
          <select
            id={id}
            value={value}
            disabled={locked}
            aria-invalid={invalid || undefined}
            aria-describedby={details ? id + '-text' : undefined}
            onChange={(event) => {
              const item = options.find((item) => item.value === event.currentTarget.value);
              if (item && !item.disabled && !locked) onChoose(item.value);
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
            label={label}
            value={value}
            options={options.filter((item) => item.value !== '')}
            onChoose={onChoose}
            disabled={locked}
          />
        )}
      </div>
      {details && <small id={id + '-text'}>{selected.label}</small>}
    </div>
  );
}
