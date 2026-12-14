import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { GlobalFiltersProvider } from "@/hooks/useGlobalFilters";
import { AuthProvider } from "@/lib/auth";
import type { Role } from "@/lib/permissions";

export function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 10_000,
        gcTime: 5 * 60_000,
        retry: 1,
        refetchOnWindowFocus: false,
        refetchIntervalInBackground: false,
      },
    },
  });
}

export function AppProviders({
  children,
  initialRole,
  queryClient,
}: {
  children: React.ReactNode;
  initialRole?: Role;
  queryClient?: QueryClient;
}) {
  const [client] = React.useState(() => queryClient ?? createQueryClient());

  return (
    <QueryClientProvider client={client}>
      <AuthProvider initialRole={initialRole}>
        <GlobalFiltersProvider>{children}</GlobalFiltersProvider>
      </AuthProvider>
    </QueryClientProvider>
  );
}
