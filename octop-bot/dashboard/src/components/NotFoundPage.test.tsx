import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import NotFoundPage from "./NotFoundPage";

const { mockUseCurrentUser } = vi.hoisted(() => ({
  mockUseCurrentUser: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

vi.mock("../hooks/useCurrentUser", () => ({
  useCurrentUser: () => mockUseCurrentUser(),
}));

beforeEach(() => {
  mockUseCurrentUser.mockReset();
});

describe("NotFoundPage", () => {
  it("shows a gentle missing-page message and falls back to home when unauthenticated", () => {
    mockUseCurrentUser.mockReturnValue(null);
    render(
      <MemoryRouter>
        <NotFoundPage />
      </MemoryRouter>,
    );

    expect(screen.getByText("common.notFound")).toBeInTheDocument();
    expect(screen.getByText("common.notFoundHint")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "common.backHome" }),
    ).toBeInTheDocument();
  });

  it("offers a direct path back to chat when the user can access chat", () => {
    mockUseCurrentUser.mockReturnValue({
      id: 1,
      username: "alice",
      role: "admin",
      permissions: ["chat"],
    });
    render(
      <MemoryRouter>
        <NotFoundPage />
      </MemoryRouter>,
    );

    expect(
      screen.getByRole("button", { name: "common.backToChat" }),
    ).toBeInTheDocument();
  });
});
