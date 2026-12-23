import createClient, { type ClientOptions } from "openapi-fetch";
import type { components, paths } from "./schema";

export type Schemas = components["schemas"];

export const createApi = (options: ClientOptions) => createClient<paths>(options);
