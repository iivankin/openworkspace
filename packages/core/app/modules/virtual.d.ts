declare module "virtual:open-workspace/modules" {
  const modules: readonly import("./contract.ts").ClientModule[];
  export default modules;
}
