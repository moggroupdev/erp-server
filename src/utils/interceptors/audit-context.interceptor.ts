import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Request } from 'express';
import { Observable } from 'rxjs';
import { REQUEST_USER_KEY } from 'src/utils/constants';
import { setAuditActor, setAuditOperationName } from 'src/utils/audit/audit.context';
import { User } from 'src/utils/types';

function buildAuditOperationName(request: Request): string | null {
  const routePath = typeof request.route?.path === 'string' ? request.route.path : null;
  const baseUrl = request.baseUrl || '';
  const fallbackPath = request.path || '';
  const path = routePath ? `${baseUrl}${routePath}` : fallbackPath;
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;

  if (!normalizedPath || normalizedPath === '/') {
    return routePath || fallbackPath ? `${request.method} ${normalizedPath}` : null;
  }

  return `${request.method} ${normalizedPath}`;
}

/**
 * Runs after auth guards. Copies actor snapshots into the mutable ALS store
 * established by AuditContextMiddleware (so RxJS does not need to re-enter ALS).
 */
@Injectable()
export class AuditContextInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest<Request & { [REQUEST_USER_KEY]?: User }>();
    const user = request[REQUEST_USER_KEY];

    setAuditOperationName(buildAuditOperationName(request));

    if (user) {
      setAuditActor({
        actorUserId: user.id,
        actorName: user.name,
        actorIsAdmin: user.isAdmin,
        actorRoleId: user.roleId,
        actorDepartmentId: user.departmentId,
      });
    }

    return next.handle();
  }
}
