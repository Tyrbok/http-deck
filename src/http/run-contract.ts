import type { HttpResult } from './transport'
import type { HttpRequest } from './requests'

export type HttpRunHistoryStatus = 'saved' | 'excluded' | 'unavailable' | 'too_large' | 'not_saved'
export type HttpRunOutput = { result: HttpResult; history: HttpRunHistoryStatus; historyId?: string; request?: HttpRequest }
