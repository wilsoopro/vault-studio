/**
 * web/src/components/ThemePicker.tsx — the Settings → Appearance theme picker.
 *
 * A native radio group (fieldset + legend), so arrow keys move between themes
 * and screen readers announce "n of m". Each option previews ITSELF: the swatch
 * carries its own `data-theme`, and because every palette is a set of CSS
 * custom properties scoped by that attribute, the swatch's subtree resolves
 * that theme's colours whatever the page theme is. No colour is duplicated in
 * TypeScript. Stateless (value/onChange) so it renders in a node unit test.
 */
import { THEMES, type ThemeId } from "../lib/theme";

export function ThemePicker({ value, onChange }: { value: ThemeId; onChange: (id: ThemeId) => void }) {
  return (
    <fieldset className="vs-theme-picker" data-testid="theme-picker">
      <legend>Colour theme</legend>
      <div className="vs-theme-grid">
        {THEMES.map((t) => (
          <label key={t.id} className="vs-theme-option" data-testid={`theme-option-${t.id}`}>
            <input type="radio" name="vs-theme" value={t.id} checked={value === t.id} onChange={() => onChange(t.id)} />
            {/* Preview: page, a neutral text line, a dim line and an accent pill. */}
            <span className="vs-theme-swatch" data-theme={t.id} aria-hidden="true">
              <span className="vs-theme-swatch-line" />
              <span className="vs-theme-swatch-line vs-theme-swatch-dim" />
              <span className="vs-theme-swatch-pill" />
            </span>
            <span className="vs-theme-text">
              <span className="vs-theme-name">{t.label}</span>
              <span className="vs-theme-desc">{t.description}</span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
