/**
 * Controls a signed-in plan must not exercise.
 *
 * Logout ends the session. Password changes and account deletion are
 * destructive. Payment submits stay on the existing sensitive-submit guard;
 * the labels here are the ones the grounded plan would otherwise click.
 * Ordinary shop, help, and account controls are not in this list.
 */

const UNSAFE_SIGNED_IN = /\b(log[\s-]*out|sign[\s-]*out|logout|signout|change[\s-]*password|update[\s-]*password|reset[\s-]*password|delete[\s-]*account|close[\s-]*account|deactivate[\s-]*account|pay\s+now|place\s+order)\b/i;

export function isUnsafeSignedInAction(text: string): boolean {
  return UNSAFE_SIGNED_IN.test(text);
}

export function formHasPassword(form: { fields?: string[]; inputs?: Array<{ type?: string; name?: string }> }): boolean {
  if ((form.inputs || []).some(input => (input.type || '').toLowerCase() === 'password')) return true;
  return (form.fields || []).some(field => field.toLowerCase() === 'password');
}
