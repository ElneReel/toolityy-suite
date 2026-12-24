import type { ToolCtx } from '../api';
import { EXCLUDE, Field, form, GAMES } from '../form';

export const FIELDS: Field[] = [
  { k: 'previews', label: 'Montrer les fenêtres en miniature', type: 'check', def: true },
  GAMES,
  EXCLUDE
];

export const options = (host: HTMLElement, ctx: ToolCtx) => form(host, ctx, FIELDS);
