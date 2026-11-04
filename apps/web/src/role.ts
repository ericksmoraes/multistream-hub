import { createContext, useContext } from "react";
import { can, type Role } from "./api";

export const RoleContext = createContext<Role>("viewer");
/** Papel do usuário logado: a interface esconde o que ele não pode fazer (a API também recusa). */
export function useCan(): (need: Role) => boolean {
  const role = useContext(RoleContext);
  return (need) => can(role, need);
}
