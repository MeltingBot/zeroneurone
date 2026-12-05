import { Plus } from 'lucide-react';

interface ColorSwatchesProps {
  value: string | null;
  onChange: (color: string | null) => void;
  colors: readonly string[];
  /** Tooltip of the "no colour" swatch (null value) */
  noneLabel: string;
  /** Tooltip of the free colour input */
  customLabel: string;
  testId?: string;
}

/**
 * A row of colour swatches: none (null), a palette, and a free colour input
 * outlined like the palette once chosen.
 */
export function ColorSwatches({ value, onChange, colors, noneLabel, customLabel, testId }: ColorSwatchesProps) {
  const isCustom = value !== null && !colors.includes(value);
  const ring = (on: boolean) => (on ? 'border-accent ring-2 ring-accent/30' : 'border-border-default');
  return (
    <div className="flex gap-1 flex-wrap" data-testid={testId}>
      <button
        type="button"
        onClick={() => onChange(null)}
        className={`w-6 h-6 rounded border ${ring(value === null)} bg-bg-tertiary flex items-center justify-center text-xs text-text-tertiary`}
        title={noneLabel}
        aria-label={noneLabel}
        aria-pressed={value === null}
      >
        ×
      </button>
      {colors.map((c) => (
        <button
          type="button"
          key={c}
          onClick={() => onChange(c)}
          className={`w-6 h-6 rounded border ${ring(value === c)}`}
          style={{ backgroundColor: c }}
          title={c}
          aria-label={c}
          aria-pressed={value === c}
        />
      ))}
      <label
        className={`relative w-6 h-6 rounded border overflow-hidden cursor-pointer ${ring(isCustom)}`}
        style={{ backgroundColor: isCustom ? value : undefined }}
        title={customLabel}
      >
        {!isCustom && (
          <Plus size={12} className="absolute inset-0 m-auto text-text-tertiary pointer-events-none" />
        )}
        <input
          type="color"
          value={value ?? '#64748b'}
          onChange={(e) => onChange(e.target.value)}
          aria-label={customLabel}
          data-testid={testId ? `${testId}-custom` : undefined}
          className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
        />
      </label>
    </div>
  );
}
