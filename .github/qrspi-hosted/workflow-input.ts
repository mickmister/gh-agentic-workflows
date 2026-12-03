import {Ajv} from 'ajv';
/** Errors expose schema paths and constraints only, never submitted values. */
export function validateWorkflowInput(schema:any, input:unknown) {
  const validate=new Ajv({strict:true,allErrors:true}).compile(schema);
  if(validate(input)) return;
  const errors=(validate.errors ?? []).filter(e=>e.keyword!=='oneOf');
  const process=errors.find(e=>e.instancePath==='/assignment/process');
  const error=process ?? errors[0];
  const field=(error?.instancePath ?? '/').replace(/[^a-zA-Z0-9_\/-]/g,'?').slice(0,200);
  const constraint=process ? 'must contain 1..40 characters using lowercase letters, digits and hyphens; start with a letter or digit' : error?.message ?? 'does not match schema';
  throw new Error(`Invalid workflow inputs at ${field}: ${constraint}`);
}
