--!strict
local oad = require("@openagentd")

return {
	tools = {
		oad.defineTool({
			name = "echo",
			description = "Echo text from Luau.",
			readOnly = true,
			input = {
				type = "object",
				properties = {
					text = { type = "string", description = "Text to echo." },
				},
				required = { "text" },
			},
			run = function(args)
				return "luau: " .. tostring(args.text or "")
			end,
		}),
	},
	commands = {
		ping = function(ctx)
			ctx.toast("Pong from Luau", "success")
			return { ok = true }
		end,
	},
}
