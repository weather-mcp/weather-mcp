/**
 * Data anonymization utilities for privacy-first analytics
 * Ensures no PII is collected as per docs/analytics/LOCAL_ANALYTICS_GUIDE.md
 */

import crypto from 'crypto';
import { AnalyticsEvent, AnalyticsLevel } from './types.js';

/**
 * Raw event data before anonymization
 * Includes all possible fields that might be collected
 */
interface RawEventData {
  version: string;
  tool: string;
  status: 'success' | 'error';
  timestamp_hour: string;
  analytics_level?: AnalyticsLevel;
  error_type?: string;
  response_time_ms?: number;
  service?: string;
  cache_hit?: boolean;
  retry_count?: number;
  country?: string;
  session_id?: string;
  sequence_number?: number;
}

/**
 * Anonymize event data based on analytics level
 * Strips sensitive information and ensures privacy compliance
 */
export function anonymizeEvent(
  rawData: RawEventData,
  level: AnalyticsLevel,
  salt?: string
): AnalyticsEvent {
  // Base event (minimal level) - always included
  const baseEvent = {
    version: rawData.version,
    tool: rawData.tool,
    status: rawData.status,
    timestamp_hour: rawData.timestamp_hour,
    analytics_level: 'minimal' as const,
    ...(rawData.status === 'error' && rawData.error_type ? { error_type: rawData.error_type } : {}),
  };

  // Return minimal level (no additional data)
  if (level === 'minimal') {
    return baseEvent;
  }

  // Standard level - add performance metrics
  const standardEvent = {
    ...baseEvent,
    analytics_level: 'standard' as const,
    ...(rawData.response_time_ms !== undefined && { response_time_ms: rawData.response_time_ms }),
    ...(rawData.service && { service: rawData.service }),
    ...(rawData.cache_hit !== undefined && { cache_hit: rawData.cache_hit }),
    ...(rawData.retry_count !== undefined && { retry_count: rawData.retry_count }),
    ...(rawData.country && { country: rawData.country }),
  };

  // Return standard level
  if (level === 'standard') {
    return standardEvent;
  }

  // Detailed level - add anonymized workflow data
  const detailedEvent = {
    ...standardEvent,
    analytics_level: 'detailed' as const,
    ...(rawData.session_id && { session_id: hashSessionId(rawData.session_id, salt) }),
    ...(rawData.sequence_number !== undefined && { sequence_number: rawData.sequence_number }),
  };

  return detailedEvent;
}

/**
 * Create one-way hash of session ID
 * Cannot be reversed to identify users
 */
function hashSessionId(sessionId: string, salt?: string): string {
  // Salt should always be provided by config (auto-generated)
  // Fallback to environment variable if somehow not provided
  const sessionSalt = salt || process.env.ANALYTICS_SALT || '';

  if (!sessionSalt) {
    throw new Error('Analytics salt must be provided for session ID hashing');
  }

  return crypto
    .createHash('sha256')
    .update(sessionId + sessionSalt)
    .digest('hex')
    .substring(0, 16); // Shortened for storage efficiency
}

/**
 * The start of the UTC hour that holds this time. In UTC, because the hour of this computer's own clock starts at 15,
 * 30 or 45 minutes past in some zones, and the event would show the zone.
 */
export function roundToHour(date: Date): string {
  const rounded = new Date(date);
  rounded.setUTCMinutes(0, 0, 0);
  return rounded.toISOString();
}
