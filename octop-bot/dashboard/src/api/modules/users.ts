import { request } from "../request";

export interface UserSummaryDto {
  id: number;
  username: string;
  display_name?: string | null;
  role?: string;
  disabled?: boolean;
}

export interface CreateUserBody {
  username: string;
  password: string;
  display_name?: string | null;
  role?: string;
}

export const usersApi = {
  list: <T = UserSummaryDto>() => request<T[]>("/users"),

  create: <T = UserSummaryDto>(body: CreateUserBody) =>
    request<T>("/users", {
      method: "POST",
      body: JSON.stringify(body),
    }),

  permissionsCatalog: <T = unknown>() => request<T[]>("/users/permissions"),
};
