# Plugins Manager - Disabled (Removed External Dependencies)
from fastapi import APIRouter
plugins_router = APIRouter()
class PluginSubprocessManager:
    async def start_plugins(self): pass
    async def stop_plugins(self): pass
plugin_manager = PluginSubprocessManager()
