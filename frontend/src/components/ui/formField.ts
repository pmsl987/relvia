/**
 * One labeled form row's label wiring (UiFormField → the control
 * shells): the row generates the label's id and the control's id and
 * provides both; the shells attach them on their own roots.
 * Input-like shells (UiInput, UiSelect's trigger, UiCheckbox) take
 * the control id — the label's `for` names them and a label click
 * lands in the control. The radiogroup (UiSegmented) takes the label
 * id as `aria-labelledby` — a div is not a labelable element, so
 * `for` cannot reach it. A row with an empty label provides nothing:
 * a checkbox cluster has no name to point at, so its controls stay
 * unwired. Injection is optional — a control outside a form row
 * simply never wires. The wiring is decided when the row mounts, from
 * the label it mounts with — a label that changes later does not
 * rewire. One wired shell per labeled row: two would share the
 * control id, and a row whose control is none of the wired shells
 * leaves the label's `for` dangling (browsers ignore that).
 */
import { inject, provide, type InjectionKey } from 'vue'

export interface FormFieldLabel {
  /** The row's <label> element id — the group shells' aria-labelledby. */
  labelId: string
  /** The control's id — the input-like shells' id (the label's `for`). */
  controlId: string
}

const formFieldKey: InjectionKey<FormFieldLabel> = Symbol('formFieldLabel')

export function provideFormFieldLabel(wiring: FormFieldLabel): void {
  provide(formFieldKey, wiring)
}

export function useFormFieldLabel(): FormFieldLabel | null {
  return inject(formFieldKey, null)
}
