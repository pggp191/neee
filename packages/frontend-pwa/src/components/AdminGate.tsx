import type { ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { Alert } from 'antd';
import { sessionRole } from '../api.js';
import { isAdminRoute } from '../pwa_routes.js';

/**
 * UX barrier for admin surfaces. Fastify still 403s the APIs.
 * Menu hiding is not authorization.
 */
export function AdminGate({ children }: { children: ReactNode }) {
  const location = useLocation();
  if (isAdminRoute(location.pathname) && sessionRole() !== 'admin') {
    return (
      <Alert
        role="alert"
        type="warning"
        showIcon
        message="Admin only"
        description="Policies, Training Review, and Gates are admin surfaces. Fastify still returns 403 if a clerk calls those APIs. Hiding a menu item is not authorization."
      />
    );
  }
  return children;
}
