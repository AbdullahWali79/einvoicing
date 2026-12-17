import { handle } from '../_lib/app.js';

export const onRequest = (context) => handle(context.request, context.env);
