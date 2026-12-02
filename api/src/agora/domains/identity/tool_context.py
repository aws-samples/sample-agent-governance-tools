"""Derive reserved caller-context requirements from the registered MCP tool schema."""
import json

OWNER_ARGUMENT = "agora_user_id"


def tool_context_contracts(inline: str) -> dict[str, bool]:
    """A caller argument is never evidence that a tool declares trusted context.

    Missing/malformed schemas cannot be interpreted as an opt-out. This contract
    authenticates the reserved caller email only; business row/tenant authorization
    remains the responsibility of the MCP implementation.
    """
    document = json.loads(inline)
    tools = document.get("tools") if isinstance(document, dict) else None
    if not isinstance(tools, list):
        raise ValueError("The registered MCP tools document must contain a tools list")
    contracts = {}
    for tool in tools:
        if not isinstance(tool, dict):
            raise ValueError("Invalid MCP tool")
        name = tool.get("name")
        schema = tool.get("inputSchema")
        if isinstance(schema, dict) and isinstance(schema.get("json"), dict):
            schema = schema["json"]
        if not isinstance(name, str) or not name or name in contracts:
            raise ValueError("MCP tool names must be unique and nonempty")
        if not isinstance(schema, dict) or schema.get("type") != "object":
            raise ValueError("MCP tool must declare an object input schema")
        properties = schema.get("properties", {})
        if not isinstance(properties, dict):
            raise ValueError("Invalid MCP tool properties")
        declares_owner = OWNER_ARGUMENT in properties
        if declares_owner:
            owner = properties[OWNER_ARGUMENT]
            if not isinstance(owner, dict) or owner.get("type") != "string":
                raise ValueError("Reserved caller identity must be a string")
        contracts[name] = declares_owner
    return contracts
