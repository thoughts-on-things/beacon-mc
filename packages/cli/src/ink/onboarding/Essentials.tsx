import { Box, Text, useInput } from "ink";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import {
  advancedFields,
  essentialFields,
  essentialsErrors,
  type OnboardingState,
} from "../../onboarding-model.js";
import {
  isFieldRequired,
  setupFields,
  setupHasErrors,
  setupValue,
  validateSetupField,
  type SetupField,
  type SetupFieldId,
  type SetupFieldOption,
  type SetupFieldSuggestion,
} from "../../setup-model.js";
import { minecraftRuntimePresetById } from "../../minecraft-runtime.js";
import { Button, Callout, Hint } from "../Layout.js";
import { color, glyph } from "../theme.js";
import type { Actions } from "./App.js";

type Control =
  | { kind: "field"; field: SetupFieldId }
  | { kind: "reveal"; field: SetupFieldId }
  | { kind: "toggleAdvanced" }
  | { kind: "back" }
  | { kind: "continue" };

export function Essentials({ state, actions }: { state: OnboardingState; actions: Actions }): ReactNode {
  const blocking = setupHasErrors(essentialsErrors(state.draft));
  const fields = essentialFields(state.draft);
  const adv = state.showAdvanced ? advancedFields() : [];
  const visibleFields = [...fields, ...adv];

  const controls: Control[] = [
    { kind: "toggleAdvanced" },
    ...visibleFields.flatMap((field): Control[] => {
      const spec = setupFields[field];
      if (spec.sensitive && !state.revealSecret) {
        return [{ kind: "reveal", field }];
      }
      return [{ kind: "field", field }];
    }),
    { kind: "back" },
    { kind: "continue" },
  ];

  const [focus, setFocus] = useState(1); // skip toggleAdvanced, start on first field

  // Clamp focus when the control list shrinks (collapsing Advanced, switching
  // ingress mode, revealing/hiding secrets all add/remove controls).
  useEffect(() => {
    if (focus >= controls.length) setFocus(Math.max(0, controls.length - 1));
  }, [controls.length, focus]);

  const current = controls[focus] ?? controls[0];
  const focusingTextField = current?.kind === "field" && setupFields[current.field].options == null;
  const focusingSelect = current?.kind === "field" && setupFields[current.field].options != null;

  useInput(
    (input, key) => {
      if (key.tab && key.shift) {
        setFocus((f) => (f - 1 + controls.length) % controls.length);
        return;
      }
      if (key.tab) {
        setFocus((f) => (f + 1) % controls.length);
        return;
      }
      if (!focusingTextField) {
        // Arrow keys for control nav, but only when no text input owns them.
        if (key.upArrow) {
          setFocus((f) => (f - 1 + controls.length) % controls.length);
          return;
        }
        if (key.downArrow) {
          setFocus((f) => (f + 1) % controls.length);
          return;
        }
      }
      if (focusingSelect) {
        if (key.leftArrow) {
          rotateSelect(current as Extract<Control, { kind: "field" }>, state, actions, -1);
          return;
        }
        if (key.rightArrow) {
          rotateSelect(current as Extract<Control, { kind: "field" }>, state, actions, 1);
          return;
        }
      }
      if (key.return && !focusingTextField) {
        activate(current, actions);
      }
      if (key.ctrl && (input === "a" || input === "A")) {
        actions.toggleAdvanced();
      }
    },
    { isActive: true },
  );

  return (
    <Box flexDirection="column" gap={1}>
      <Box justifyContent="space-between">
        <Text bold>A few required values</Text>
        <Button
          label={state.showAdvanced ? `${glyph.check} Advanced` : "Show advanced"}
          selected={focus === 0}
        />
      </Box>
      <Text color={color.muted}>
        Tab/↑↓ moves between fields and buttons. Enter accepts Minecraft runtime suggestions. Fields marked * are required.
      </Text>

      <Box flexDirection="column" gap={1}>
        {visibleFields.map((field) => {
          const spec = setupFields[field];
          const value = setupValue(state.draft, field);
          const error =
            state.errors[field] ?? validateSetupField(state.draft, field);
          const required = isFieldRequired(state.draft, field);
          const fieldIndex = controls.findIndex(
            (c) =>
              (c.kind === "field" && c.field === field) ||
              (c.kind === "reveal" && c.field === field),
          );
          const focused = focus === fieldIndex;
          return (
            <Field
              key={field}
              spec={spec}
              value={value}
              required={required}
              error={error}
              focused={focused}
              revealed={state.revealSecret}
              onEdit={(next) => actions.editField(field, next)}
              onAcceptSuggestion={(suggestion) =>
                acceptSuggestion(field, suggestion, actions)
              }
            />
          );
        })}
      </Box>

      {state.message.length > 0 && (
        <Callout tone="warning">{state.message}</Callout>
      )}

      <Box gap={1}>
        <Button
          label={`${glyph.chevron} Back`}
          selected={controls[focus]?.kind === "back"}
        />
        <Button
          label={
            blocking ? "Fill required fields" : `Continue ${glyph.arrowRight}`
          }
          selected={controls[focus]?.kind === "continue"}
          tone={blocking ? "default" : "primary"}
        />
      </Box>

      <Box gap={2}>
        <Hint keys="Tab" label="next field" />
        <Hint keys="↑↓" label="move (non-text)" />
        <Hint keys="←→" label="select options" />
        <Hint keys="Ctrl+A" label="advanced" />
        <Hint keys="Enter" label="complete/activate" />
        <Hint keys="Esc" label="back" />
      </Box>
    </Box>
  );
}

function activate(current: Control | undefined, actions: Actions) {
  if (current == null) return;
  switch (current.kind) {
    case "toggleAdvanced":
      actions.toggleAdvanced();
      return;
    case "reveal":
      actions.toggleReveal();
      return;
    case "back":
      actions.back();
      return;
    case "continue":
      actions.advance();
      return;
  }
}

function acceptSuggestion(field: SetupFieldId, suggestion: SetupFieldSuggestion, actions: Actions) {
  if (suggestion.presetId != null) {
    const preset = minecraftRuntimePresetById(suggestion.presetId);
    if (preset != null) {
      actions.editField("mcImage", preset.mcImage);
      actions.editField("mcVersion", preset.mcVersion);
      return;
    }
  }
  actions.editField(field, suggestion.value);
}

function rotateSelect(
  current: Extract<Control, { kind: "field" }>,
  state: OnboardingState,
  actions: Actions,
  delta: number,
) {
  const spec = setupFields[current.field];
  const options = spec.options;
  if (options == null || options.length === 0) return;
  const value = setupValue(state.draft, current.field);
  const idx = options.findIndex((opt) => opt.value === value);
  const nextIdx = ((idx === -1 ? 0 : idx) + delta + options.length) % options.length;
  const next = options[nextIdx];
  if (next) actions.editField(current.field, next.value);
}

function Field({
  spec,
  value,
  required,
  error,
  focused,
  revealed,
  onEdit,
  onAcceptSuggestion,
}: {
  spec: SetupField;
  value: string;
  required: boolean;
  error: string | undefined;
  focused: boolean;
  revealed: boolean;
  onEdit: (next: string) => void;
  onAcceptSuggestion: (suggestion: SetupFieldSuggestion) => void;
}): ReactNode {
  const labelColor = error == null ? color.accent : color.danger;
  if (spec.sensitive && !revealed) {
    return (
      <Box flexDirection="column">
        <Box gap={1}>
          <Text bold color={labelColor}>{`${spec.label}${required ? " *" : ""}`}</Text>
          <Button
            label={value.length > 0 ? "Reveal to edit" : "Enter secret"}
            selected={focused}
          />
        </Box>
        <Masked value={value} />
        <Text color={error == null ? color.muted : color.danger}>
          {error ?? "Secret hidden. Select the button above to edit it."}
        </Text>
      </Box>
    );
  }

  return (
    <Box flexDirection="column">
      <Box gap={1}>
        <Text bold color={labelColor}>{`${spec.label}${required ? " *" : ""}`}</Text>
        {spec.sensitive && (
          <Button label="Hide secret" selected={false} />
        )}
      </Box>
      {spec.options != null ? (
        <SelectField value={value} options={spec.options} focused={focused} />
      ) : (
        <InputField
          value={value}
          required={required}
          focused={focused}
          mask={spec.sensitive ? "•" : undefined}
          suggestions={spec.suggestions}
          onEdit={onEdit}
          onAcceptSuggestion={onAcceptSuggestion}
        />
      )}
      {focused && spec.suggestions != null && spec.suggestions.length > 0 && (
        <SuggestionList value={value} suggestions={spec.suggestions} />
      )}
      <Text color={error == null ? color.muted : color.danger}>{error ?? spec.hint}</Text>
    </Box>
  );
}

function InputField({
  value,
  required,
  focused,
  mask,
  suggestions,
  onEdit,
  onAcceptSuggestion,
}: {
  value: string;
  required: boolean;
  focused: boolean;
  mask?: string;
  suggestions?: readonly SetupFieldSuggestion[];
  onEdit: (next: string) => void;
  onAcceptSuggestion: (suggestion: SetupFieldSuggestion) => void;
}): ReactNode {
  const [cursor, setCursor] = useState(value.length);
  const matches = focused && suggestions != null ? matchingSuggestions(value, suggestions) : [];

  // Snap the cursor back inside the value if it shrank elsewhere (e.g. ingress
  // mode flip clears the Tailscale key while this field is unmounted).
  useEffect(() => {
    if (cursor > value.length) setCursor(value.length);
  }, [value.length, cursor]);

  // Bypass ink-text-input here so ctrl+letter shortcuts (Ctrl+A toggles
  // Advanced) don't leak the letter into the field. ink-text-input only
  // filters ctrl+c; every other ctrl combo falls through and gets inserted.
  useInput(
    (input, key) => {
      if (key.ctrl || key.meta) return;
      if (key.tab || key.upArrow || key.downArrow || key.escape) return;
      if (key.return) {
        const suggestion = matches[0];
        if (suggestion != null) {
          onAcceptSuggestion(suggestion);
          setCursor(suggestion.value.length);
        }
        return;
      }
      if (key.leftArrow) {
        setCursor((c) => Math.max(0, c - 1));
        return;
      }
      if (key.rightArrow) {
        setCursor((c) => Math.min(value.length, c + 1));
        return;
      }
      if (key.backspace || key.delete) {
        if (cursor === 0) return;
        onEdit(value.slice(0, cursor - 1) + value.slice(cursor));
        setCursor((c) => c - 1);
        return;
      }
      if (input.length === 0) return;
      onEdit(value.slice(0, cursor) + input + value.slice(cursor));
      setCursor((c) => c + input.length);
    },
    { isActive: focused },
  );

  const placeholder = required ? "required" : "optional";
  const displayed = mask != null && value.length > 0 ? mask.repeat(value.length) : value;

  return (
    <Box borderStyle="single" borderColor={focused ? color.accent : color.muted} paddingX={1}>
      <Text>{renderInput(displayed, placeholder, focused, cursor)}</Text>
    </Box>
  );
}

export function matchingSuggestions(
  value: string,
  suggestions: readonly SetupFieldSuggestion[],
): SetupFieldSuggestion[] {
  const needle = value.trim().toLowerCase();
  if (needle.length === 0) return suggestions.slice(0, 3);
  return suggestions
    .filter((suggestion) =>
      `${suggestion.value} ${suggestion.label} ${suggestion.detail}`.toLowerCase().includes(needle),
    )
    .slice(0, 3);
}

function SuggestionList({
  value,
  suggestions,
}: {
  value: string;
  suggestions: readonly SetupFieldSuggestion[];
}): ReactNode {
  const matches = matchingSuggestions(value, suggestions);
  if (matches.length === 0) return null;
  return (
    <Box flexDirection="column">
      {matches.map((suggestion, index) => (
        <Box key={`${suggestion.value}-${index}`} gap={1}>
          <Text color={index === 0 ? color.accent : color.faint}>{index === 0 ? "↵" : " "}</Text>
          <Text color={color.cyan}>{suggestion.value}</Text>
          <Text color={color.muted}>{suggestion.detail}</Text>
        </Box>
      ))}
    </Box>
  );
}

function renderInput(value: string, placeholder: string, focused: boolean, cursor: number): ReactNode {
  if (value.length === 0) {
    if (!focused) return <Text color={color.faint}>{placeholder}</Text>;
    const head = placeholder[0] ?? " ";
    const tail = placeholder.slice(1);
    return (
      <>
        <Text inverse>{head}</Text>
        {tail.length > 0 && <Text color={color.faint}>{tail}</Text>}
      </>
    );
  }
  if (!focused) return <Text>{value}</Text>;
  const before = value.slice(0, cursor);
  const at = value[cursor] ?? " ";
  const after = cursor < value.length ? value.slice(cursor + 1) : "";
  return (
    <>
      {before.length > 0 && <Text>{before}</Text>}
      <Text inverse>{at}</Text>
      {after.length > 0 && <Text>{after}</Text>}
    </>
  );
}

function SelectField({
  value,
  options,
  focused,
}: {
  value: string;
  options: readonly SetupFieldOption[];
  focused: boolean;
}): ReactNode {
  const match = options.find((opt) => opt.value === value);
  return (
    <Box borderStyle="single" borderColor={focused ? color.accent : color.muted} paddingX={1} gap={1}>
      <Text color={focused ? color.accent : color.muted}>{focused ? "‹" : " "}</Text>
      <Text bold={focused}>{match?.label ?? value}</Text>
      <Text color={focused ? color.accent : color.muted}>{focused ? "›" : " "}</Text>
      {focused && <Text color={color.faint}>(← → to change)</Text>}
    </Box>
  );
}

function Masked({ value }: { value: string }): ReactNode {
  const masked = value.length > 0 ? "*".repeat(Math.min(value.length, 32)) : "(not set)";
  return (
    <Box borderStyle="single" borderColor={color.muted} paddingX={1}>
      <Text color={value.length > 0 ? color.cyan : color.faint}>{masked}</Text>
    </Box>
  );
}
