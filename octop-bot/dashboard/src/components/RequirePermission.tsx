import { Spin } from "antd";
import { useLocation } from "react-router-dom";
import { useCurrentUser } from "../hooks/useCurrentUser";
import { canAccessPath } from "../utils/permissions";
import ForbiddenPage from "./ForbiddenPage";

interface Props {
  children: React.ReactNode;
  /** Override route path when checking permission for a keep-alive surface. */
  path?: string;
}

/**
 * Wraps routes that have a module permission (or admin-only paths).
 * Shows a spinner while /auth/me is loading, and a permission-denied
 * page when the current user cannot access the path.
 */
export default function RequirePermission({ children, path }: Props) {
  const user = useCurrentUser();
  const location = useLocation();
  const targetPath = path ?? location.pathname;

  if (user === null) {
    return (
      <div
        style={{
          height: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <Spin size="large" />
      </div>
    );
  }

  if (!canAccessPath(user, targetPath)) {
    return <ForbiddenPage />;
  }

  return <>{children}</>;
}
