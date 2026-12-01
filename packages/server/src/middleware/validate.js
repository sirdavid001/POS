// Zod's own English wording ("Too small: expected string to have >=8
// characters"). Schemas that set their own message are shown as written.
const ZOD_DEFAULT_MESSAGE = /^(?:Invalid input|Invalid option|Invalid (?:string|number):|Invalid key in|Invalid value in|Invalid discriminator|Too (?:big|small):|Unrecognized keys?:)/;
const FIELD_LABELS = { phone: 'phone number', logo_url: 'logo', tax_rate: 'tax rate' };

function fieldLabel(path = []) {
  const key = [...path].reverse().find((part) => typeof part === 'string' && !['body', 'query', 'params'].includes(part));
  if (!key) return '';
  return FIELD_LABELS[key] || key
    .replace(/_id$/, '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .toLowerCase()
    .trim();
}

// One sentence telling people what to fix in the first field that failed.
export function validationMessage(issue) {
  if (!issue) return 'Check the details you entered and try again.';
  if (issue.message && !ZOD_DEFAULT_MESSAGE.test(issue.message)) return issue.message;
  const label = fieldLabel(issue.path);
  if (!label) return 'Check the details you entered and try again.';
  const Label = label[0].toUpperCase() + label.slice(1);
  const limit = String(issue.minimum ?? issue.maximum ?? '');
  switch (issue.code) {
    case 'invalid_type':
      return /received (?:undefined|null)$/.test(issue.message || '') ? `Enter the ${label}.` : `Check the ${label}.`;
    case 'too_small':
      if (issue.origin === 'string') return Number(limit) <= 1 ? `Enter the ${label}.` : `${Label} must be at least ${limit} characters.`;
      if (issue.origin === 'number') return `${Label} must be ${issue.inclusive === false ? 'more than' : 'at least'} ${limit}.`;
      return `Check the ${label}.`;
    case 'too_big':
      if (issue.origin === 'string') return `${Label} must be ${limit} characters or fewer.`;
      if (issue.origin === 'number') return `${Label} must be ${issue.inclusive === false ? 'less than' : 'at most'} ${limit}.`;
      return `Check the ${label}.`;
    case 'invalid_value':
      return `Choose a valid ${label}.`;
    case 'invalid_format':
      return `Enter a valid ${label}.`;
    default:
      return `Check the ${label}.`;
  }
}

// Zod validation middleware factory
export const validate = (schema) => {
  return (req, res, next) => {
    try {
      const result = schema.safeParse({
        body: req.body,
        query: req.query,
        params: req.params,
      });

      if (!result.success) {
        const errors = result.error.issues.map((issue) => ({
          field: issue.path.join('.'),
          message: issue.message,
        }));
        return res.status(400).json({ error: validationMessage(result.error.issues[0]), details: errors });
      }

      // Replace request data with parsed/sanitized values
      if (result.data.body !== undefined) req.body = result.data.body;
      if (result.data.params !== undefined) req.params = result.data.params;
      if (result.data.query !== undefined) {
        // Express 5 exposes req.query through a getter. Define a request-local
        // value instead of assigning to the read-only prototype property.
        Object.defineProperty(req, 'query', {
          configurable: true,
          enumerable: true,
          value: result.data.query,
        });
      }

      next();
    } catch {
      return res.status(400).json({ error: 'Invalid request data' });
    }
  };
};
