import type { HttpResult } from './transport'
import type { HttpRequest } from './requests'
import type { RequestVariableMap } from './request-variables'

export type HttpRunHistoryStatus = 'saved' | 'excluded' | 'unavailable' | 'too_large' | 'not_saved'
export type HttpRunOutput = {
  result: HttpResult
  history: HttpRunHistoryStatus
  historyId?: string
  request?: HttpRequest
  requestVariables?: RequestVariableMap
}
