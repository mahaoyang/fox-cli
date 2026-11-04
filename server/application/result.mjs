// Serializable application boundary. No request, response or socket references.
export function actionResult(status, value) { return { status, value }; }
