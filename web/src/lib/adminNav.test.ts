import assert from "node:assert/strict";
import test from "node:test";
import {ADMIN_NAV} from "./adminNav.ts";
test("requested administrative menus are hidden while access management remains reachable",()=>{
 const paths=ADMIN_NAV.flatMap(section=>section.items.map(item=>item.href));
 for(const path of ["/admin/agents/monitoring","/admin/mcp-tools","/admin/gateway-policies","/admin/categories"]) assert(!paths.includes(path));
 for(const path of ["/admin/tool-access","/admin/agent-access","/admin/tool-authorization","/admin/settings"]) assert(paths.includes(path));
});
