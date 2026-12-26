// The opening words of the task texts that carry an order of the owner's side, or a goal that failed before. The builders of those texts
// (driver.ts, order-watch.ts) and the choice of the model (two-models.ts) read them from here, so the two cannot drift apart.

/** An order that stands above the goal of a task. */
export const FIRST_JOB = 'Your FIRST job, before your goal';
/** The task of an order itself. */
export const ORDER_TASK = "Your task now is this order, from the owner's side";
/** Why the last task was ended (orderWatch): the first line of the next one. */
export const NEW_ORDER = "A new order from the owner's side";
export const URGENT_ORDER = "An urgent order came in from the owner's side";
export const CHANGED_ORDER = 'Your order was changed to';
/** A retry of a blocked goal. */
export const TRIED_BEFORE = 'This was tried and did not work';

/** A task text with one of these at the start of a line gets the stronger model. */
export const HARD_STARTS = [FIRST_JOB, ORDER_TASK, NEW_ORDER, URGENT_ORDER, CHANGED_ORDER, TRIED_BEFORE];
