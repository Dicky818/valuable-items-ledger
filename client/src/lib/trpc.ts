import { createTRPCReact } from "@trpc/react-query";
import type { AppRouter } from "@shared/trpc-types";

export const trpc = createTRPCReact<AppRouter>();
