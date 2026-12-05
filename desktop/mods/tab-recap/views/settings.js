import { div } from "gpui-kit";
import { Input, Popover, h_flex, v_flex } from "gpui-base";
import { CONTROL, FIELD_STATE, ICON, SETTINGS_FAIL, SETTINGS_PLACEHOLDER, SETTINGS_STATE, SPIN_MS, TINT } from "../constants.js";
import { SIZE } from "../metrics.js";
import { TEXT } from "../text.js";
import { controlOf, isCustom, isShort, flipped, hintOf, isSwitchOn, labelOf, layoutOf, optionLabel, picksOf, shownValue, toggledPick } from "../settings-model.js";
import { btn } from "../ui/button.js";
import { card } from "../ui/card.js";
import { icon } from "../ui/icon.js";
import { tint } from "../theme.js";

const stop = (_e, cx) => cx.stop_propagation();

function toggle(c, s) {
  const { t } = c;
  const on = isSwitchOn(s);
  const el = div().id(`set-${s.id}`).relative().flex_none().w(SIZE.toggleW).h(SIZE.toggleH).rounded(SIZE.round).border(SIZE.border).border_color(on ? t.accent : t.border)
    .bg(on ? t.accent : t.hover).on_mouse_down("left", stop)
    .child(div().absolute().top(SIZE.knobInset).left(on ? SIZE.toggleW - SIZE.knob - SIZE.knobInset - SIZE.border * 2 : SIZE.knobInset).size(SIZE.knob).rounded(SIZE.round).bg(on ? t.onAccent : t.muted));
  return s.locked ? el.opacity(SIZE.faint) : el.cursor_pointer().on_click((_e, cx) => c.onSave(s.id, flipped(s), cx));
}

function select(c, s) {
  const { t } = c;
  return h_flex().flex_wrap().justify_end().gap(SIZE.headGap).children(s.options.map((value) => btn(t, optionLabel(TEXT, s, value), {
    id: `set-${s.id}-${value}`, pressed: value === s.value, disabled: s.locked, tip: s.locked ? TEXT.lockedBy(s.env) : undefined, onClick: (_e, cx) => { if (value !== s.value) c.onSave(s.id, value, cx); },
  })));
}

function multi(c, s) {
  const { t } = c;
  const picked = picksOf(s);
  const customs = picked.filter((value) => !s.options.includes(value));
  const tip = s.locked ? TEXT.lockedBy(s.env) : undefined;
  return h_flex().flex_wrap().justify_end().gap(SIZE.headGap)
    .children(s.options.map((value) => btn(t, optionLabel(TEXT, s, value), { id: `set-${s.id}-${value}`, pressed: picked.includes(value), disabled: s.locked, tip, onClick: (_e, cx) => c.onSave(s.id, toggledPick(s, value), cx) })))
    .children(customs.map((value) => btn(t, TEXT.customValue(value), { id: `set-${s.id}-custom-${value}`, pressed: true, disabled: true, tip: tip ?? TEXT.customValue(value) })));
}

function choiceRow(t, id, on, label, onClick) {
  return h_flex().id(id).h(SIZE.ctl).px(SIZE.chipPad).items_center().rounded(SIZE.radiusSm).text_size(SIZE.text).whitespace_nowrap()
    .bg(on ? t.selected : t.raised).text_color(t.fg).cursor_pointer().hover((e) => e.bg(t.hover)).on_mouse_down("left", stop).on_click(onClick)
    .child(div().flex_1().truncate().child(label));
}

function dropdown(c, s) {
  const { t } = c;
  const open = c.settings.open === s.id && !s.locked;
  const trigger = h_flex().id(`set-${s.id}`).flex_none().h(SIZE.ctl).w(SIZE.fieldW).px(SIZE.chipPad).gap(SIZE.headGap).items_center().rounded(SIZE.radiusSm).border(SIZE.border)
    .border_color(open ? t.accent : t.border).bg(t.bg).text_size(SIZE.text)
    .child(div().flex_1().truncate().text_color(isCustom(s) ? t.muted : t.fg).child(shownValue(TEXT, s)))
    .child(icon("chevron", SIZE.icon, t.dim));
  if (s.locked) return div().id(`set-${s.id}-tip`).flex_none().tooltip(TEXT.lockedBy(s.env)).on_mouse_down("left", stop).child(trigger.opacity(SIZE.faint));
  const pick = (value) => (_e, cx) => { c.onPickOpen(s.id, false, cx); if (value !== s.value) c.onSave(s.id, value, cx); };
  const rows = [
    ...(isCustom(s) ? [choiceRow(t, `pick-${s.id}-custom`, true, TEXT.customValue(s.value), (_e, cx) => c.onPickOpen(s.id, false, cx))] : []),
    ...s.options.map((value) => choiceRow(t, `pick-${s.id}=${value}`, value === s.value, optionLabel(TEXT, s, value), pick(value))),
    ...(s.other ? [choiceRow(t, `pick-${s.id}-other`, false, TEXT.otherChoice, (_e, cx) => c.onOther(s.id, cx))] : []),
  ];
  return Popover.new(`pick-${s.id}`).open(open).anchor("top_right").on_open_change((next, cx) => c.onPickOpen(s.id, next, cx))
    .trigger(trigger)
    .content(v_flex().id(`pick-${s.id}-list`).min_w(SIZE.fieldW).p(SIZE.tiny2).gap(SIZE.tiny2).rounded(SIZE.radiusSm).border(SIZE.border).border_color(t.border).bg(t.raised).children(rows));
}

function picker(c, s) {
  const typing = s.other && c.settings.others.has(s.id);
  const box = dropdown(c, s);
  return typing ? v_flex().items_end().gap(SIZE.tiny2).child(box).child(entry(c, s, isShort(s) ? SIZE.numberW : SIZE.fieldW, `other-${s.id}`)) : box;
}

function entry(c, s, width, id = `set-${s.id}`) {
  const { t } = c;
  const state = c.fields.get(s.id);
  const box = h_flex().id(id).flex_none().h(SIZE.ctl).w(width).px(SIZE.chipPad).items_center().rounded(SIZE.radiusSm).border(SIZE.border)
    .border_color(c.activeField === s.id ? t.accent : t.border).bg(t.bg).on_mouse_down("left", stop);
  if (!state) return box.child(div().text_size(SIZE.text).text_color(t.muted).truncate().child(s.value));
  const shown = box.child(Input.new(state).flex_1().h_full().text_size(SIZE.text).text_color(t.fg));
  return s.locked ? shown.opacity(SIZE.faint) : shown;
}

function control(c, s) {
  const kind = controlOf(s);
  if (kind === CONTROL.toggle) return toggle(c, s);
  if (kind === CONTROL.select) return select(c, s);
  if (kind === CONTROL.dropdown) return picker(c, s);
  if (kind === CONTROL.multi) return multi(c, s);
  return entry(c, s, kind === CONTROL.number && isShort(s) ? SIZE.numberW : SIZE.fieldW);
}

function bar(t, id, w, h) {
  return div().id(id).flex_none().w(w).h(h).rounded(SIZE.radiusSm).bg(t.hover);
}

function placeholderRow(t, key, last) {
  return h_flex().id(`settings-placeholder-${key}`).gap(SIZE.gapMd).items_center().justify_between().py(SIZE.padSm).border_color(t.border).when(!last, (e) => e.border_b(SIZE.border))
    .child(v_flex().gap(SIZE.headGap).child(bar(t, `${key}-label`, SIZE.skelLabel, SIZE.skelLine)).child(bar(t, `${key}-hint`, SIZE.skelHint, SIZE.skelThin)))
    .child(bar(t, `${key}-control`, SIZE.fieldW, SIZE.ctl));
}

function placeholders(t) {
  return SETTINGS_PLACEHOLDER.groups.map((count, g) => card(t, TEXT.settingGroups[Object.keys(TEXT.settingGroups)[g]], Array.from({ length: count }, (_, i) => placeholderRow(t, `${g}-${i}`, i === count - 1))).id(`settings-placeholder-${g}`));
}

function spinning(t, name, color) {
  return icon(name, SIZE.icon, color).spin(SPIN_MS);
}

function loading(t) {
  return [h_flex().id("settings-loading").gap(SIZE.headGap).items_center().text_color(t.dim).child(spinning(t, ICON.working, t.dim)).child(TEXT.settingsLoading), ...placeholders(t)];
}

function failedPanel(c) {
  const { t, settings } = c;
  const down = settings.failure === SETTINGS_FAIL.down;
  const stale = Boolean(settings.body);
  return v_flex().id("settings-failed").gap(SIZE.gap).px(SIZE.cardPad).py(SIZE.cardPadV).rounded(SIZE.cardRadius).border(SIZE.border).border_color(t.blocked).bg(tint(t.blocked, TINT.banner))
    .child(h_flex().gap(SIZE.headGap).items_center().font_semibold().text_color(t.blocked).child(icon("blocked", SIZE.icon, t.blocked)).child(down ? TEXT.settingsDownTitle : TEXT.settingsCommandTitle))
    .child(div().text_color(t.muted).child(down ? TEXT.settingsDownBody : TEXT.settingsCommandBody))
    .when(stale, (e) => e.child(div().id("settings-stale").text_color(t.working).child(TEXT.settingsStale)))
    .child(h_flex().child(btn(t, TEXT.settingsRetry, { id: "settings-retry", icon: "refresh", onClick: c.onSettingsRetry })));
}

function notice(c) {
  const { t, settings } = c;
  if (settings.state === SETTINGS_STATE.loading && !settings.body) return loading(t);
  if (settings.state === SETTINGS_STATE.failed) return [failedPanel(c)];
  return [];
}

function status(c, s) {
  const { t } = c;
  const mark = c.settings.marks.get(s.id);
  if (!mark) return null;
  const line = h_flex().id(`status-${s.id}`).gap(SIZE.headGap).items_center().justify_end().flex_wrap().text_size(SIZE.hint);
  if (mark.phase === FIELD_STATE.saving) return line.text_color(t.dim).child(spinning(t, ICON.working, t.dim)).child(TEXT.saving);
  if (mark.phase === FIELD_STATE.saved) return line.text_color(t.done).child(icon("done", SIZE.icon, t.done)).child(TEXT.savedOk);
  if (mark.phase === FIELD_STATE.rejected) return line.text_color(t.blocked).child(icon("blocked", SIZE.icon, t.blocked)).child(mark.reason);
  return line.text_color(t.blocked).child(icon("blocked", SIZE.icon, t.blocked)).child(TEXT.fieldFailed(labelOf(TEXT, s.id), mark.reason))
    .child(btn(t, TEXT.settingsRetry, { id: `retry-${s.id}`, icon: "refresh", onClick: (_e, cx) => c.onSave(s.id, mark.value, cx) }));
}

function row(c, s, last) {
  const { t } = c;
  const hint = hintOf(TEXT, s.id);
  const note = status(c, s);
  return h_flex().id(`setting-${s.id}`).gap(SIZE.gapMd).items_center().py(SIZE.padSm).border_color(t.border).when(!last, (e) => e.border_b(SIZE.border))
    .child(v_flex().flex_1().min_w(SIZE.labelMin).gap(SIZE.tiny2)
      .child(h_flex().gap(SIZE.headGap).items_center().child(div().font_semibold().child(labelOf(TEXT, s.id))))
      .when(Boolean(hint) || s.locked, (e) => e.child(div().text_size(SIZE.hint).text_color(t.dim).child(s.locked ? TEXT.lockedBy(s.env) : hint))))
    .child(v_flex().flex_shrink(1).min_w(0).max_w(SIZE.fieldW * 2).items_end().gap(SIZE.tiny2).child(control(c, s)).when(Boolean(note), (e) => e.child(note)));
}

export function settingsStatus(c) {
  const { t, settings } = c;
  const marks = [...settings.marks.values()];
  const has = (phase) => marks.some((m) => m.phase === phase);
  const el = h_flex().id("settings-status").gap(SIZE.headGap).items_center();
  if (has(FIELD_STATE.saving)) return el.text_color(t.dim).child(spinning(t, ICON.working, t.dim)).child(TEXT.saving);
  if (has(FIELD_STATE.error)) return el.text_color(t.blocked).child(TEXT.saveFailed);
  if (has(FIELD_STATE.rejected)) return el.text_color(t.blocked).child(TEXT.saveInvalid);
  if (has(FIELD_STATE.saved)) return el.text_color(t.done).child(icon("done", SIZE.icon, t.done)).child(TEXT.savedOk);
  if (settings.state === SETTINGS_STATE.loading || settings.state === SETTINGS_STATE.refreshing) return el.text_color(t.dim).child(spinning(t, ICON.working, t.dim)).child(TEXT.settingsRefreshing);
  if (settings.state === SETTINGS_STATE.failed) return el.text_color(t.blocked).child(TEXT.settingsStaleShort);
  return el;
}

export function settingsView(c) {
  const { t, settings } = c;
  const groups = settings.body ? layoutOf(settings.body.settings) : [];
  return v_flex().id("settings").flex_1().min_h(0).overflow_y_scrollbar().px(SIZE.gutter).py(SIZE.cardPadV).gap(SIZE.gapMd)
    .children(notice(c))
    .children(groups.map((g) => card(t, TEXT.settingGroups[g.key], g.items.map((s, i) => row(c, s, i === g.items.length - 1)))));
}
