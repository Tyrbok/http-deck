import type { HttpRequest } from '../src/http/requests'
import { requestCaptureText } from '../src/http/request-variables'

// Display the parsed request, not comments or declarations from the source file.
// This is the input to the transport, not a capture of its automatic headers.
export function requestText(request: HttpRequest): string {
  return requestCaptureText(request)
}
