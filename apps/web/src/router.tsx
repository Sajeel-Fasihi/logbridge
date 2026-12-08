import { QueryClient } from "@tanstack/react-query";
import { createRootRoute, createRoute, createRouter, Outlet, redirect, type RouterHistory } from "@tanstack/react-router";
import { AppLayout } from "@/components/layout";
import { session } from "@/lib/api";
import { ActivityPage } from "@/routes/activity";
import { AgentsPage } from "@/routes/agents";
import { ConnectionDetailPage } from "@/routes/connection-detail";
import { ConnectionsPage } from "@/routes/connections";
import { ErrorsPage } from "@/routes/errors";
import { LoginPage } from "@/routes/login";
import { NewConnectionPage } from "@/routes/new-connection";
import { NewPipelinePage } from "@/routes/new-pipeline";
import { PipelineDetailPage } from "@/routes/pipeline-detail";
import { PipelinesPage } from "@/routes/pipelines";
import { SettingsPage } from "@/routes/settings";

export const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: true } },
});

const rootRoute = createRootRoute({ component: Outlet });

const loginRoute = createRoute({ getParentRoute: () => rootRoute, path: "/login", component: LoginPage });

const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "app",
  component: AppLayout,
  beforeLoad: () => {
    if (!session.get()) throw redirect({ to: "/login" });
  },
});

const indexRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/",
  beforeLoad: () => {
    throw redirect({ to: "/pipelines" });
  },
});

const agentsRoute = createRoute({ getParentRoute: () => appRoute, path: "/agents", component: AgentsPage });
const connectionsRoute = createRoute({ getParentRoute: () => appRoute, path: "/connections", component: ConnectionsPage });
const newConnectionRoute = createRoute({ getParentRoute: () => appRoute, path: "/connections/new", component: NewConnectionPage });
const connectionDetailRoute = createRoute({ getParentRoute: () => appRoute, path: "/connections/$connectionId", component: ConnectionDetailPage });
const pipelinesRoute = createRoute({ getParentRoute: () => appRoute, path: "/pipelines", component: PipelinesPage });
const newPipelineRoute = createRoute({ getParentRoute: () => appRoute, path: "/pipelines/new", component: NewPipelinePage });
const pipelineDetailRoute = createRoute({ getParentRoute: () => appRoute, path: "/pipelines/$pipelineId", component: PipelineDetailPage });
const errorsRoute = createRoute({ getParentRoute: () => appRoute, path: "/errors", component: ErrorsPage });
const activityRoute = createRoute({ getParentRoute: () => appRoute, path: "/activity", component: ActivityPage });
const settingsRoute = createRoute({ getParentRoute: () => appRoute, path: "/settings", component: SettingsPage });

const routeTree = rootRoute.addChildren([
  loginRoute,
  appRoute.addChildren([
    indexRoute,
    agentsRoute,
    connectionsRoute,
    newConnectionRoute,
    connectionDetailRoute,
    pipelinesRoute,
    newPipelineRoute,
    pipelineDetailRoute,
    errorsRoute,
    activityRoute,
    settingsRoute,
  ]),
]);

export function createAppRouter(opts: { history?: RouterHistory } = {}) {
  return createRouter({ routeTree, defaultPreload: "intent", context: {}, ...(opts.history ? { history: opts.history } : {}) });
}

export const router = createAppRouter();

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
