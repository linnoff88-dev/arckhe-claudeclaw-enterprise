import { describe, it, expect } from 'vitest';
import { classifyBedrockError } from './aws-checks.js';

describe('classifyBedrockError', () => {
  it('classifies AccessDeniedException with model-access remedy', () => {
    const err = Object.assign(new Error('access denied: not allowed'), {
      name: 'AccessDeniedException',
    });
    const result = classifyBedrockError(err);
    expect(result.code).toBe('AccessDeniedException');
    expect(result.remedy).toMatch(/modelaccess/i);
  });

  it('classifies ValidationException with model-id remedy', () => {
    const err = Object.assign(new Error('The provided model identifier is invalid'), {
      name: 'ValidationException',
    });
    const result = classifyBedrockError(err);
    expect(result.code).toBe('ValidationException');
    expect(result.remedy).toMatch(/region|inference profile/i);
  });

  it('classifies UnrecognizedClientException with credentials remedy', () => {
    const err = Object.assign(new Error('bad creds'), {
      name: 'UnrecognizedClientException',
    });
    const result = classifyBedrockError(err);
    expect(result.code).toBe('UnrecognizedClientException');
    expect(result.remedy).toMatch(/aws configure/i);
  });

  it('classifies ThrottlingException', () => {
    const err = Object.assign(new Error('throttled'), {
      name: 'ThrottlingException',
    });
    const result = classifyBedrockError(err);
    expect(result.code).toBe('ThrottlingException');
    expect(result.remedy).toMatch(/quota|retry/i);
  });

  it('falls back to a generic mapping for unknown errors', () => {
    const err = Object.assign(new Error('something else'), { name: 'WeirdError' });
    const result = classifyBedrockError(err);
    expect(result.code).toBe('WeirdError');
    expect(result.raw).toContain('something else');
  });

  it('handles plain Error without a name', () => {
    const err = new Error('mystery');
    err.name = 'Error';
    const result = classifyBedrockError(err);
    expect(result.code).toBe('Error');
  });
});
