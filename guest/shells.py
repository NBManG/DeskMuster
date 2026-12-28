"""The terminal service with more than one shell. NOCA has a single one, and a command waits until the one before it is over: after a slow command
the model could do nothing in the terminal, and after a takeover the whole task stood still for it, once for 122 seconds.

A command that comes while another is running gets a new shell in the same folder, and so do all after it. The slow one keeps its own until it
is over. Every command, also one that is waited for, is listed as an operation while it runs, so that who stops waiting for it finds it again."""
import asyncio
import os
import queue
import signal
import sys
import time
import uuid


def below(pid):
    """Every process that descends from this one."""
    parents = {}
    for entry in os.listdir('/proc'):
        if entry.isdigit():
            try:
                with open(f'/proc/{entry}/stat', encoding='utf-8', errors='replace') as file:
                    parents.setdefault(int(file.read().rpartition(')')[2].split()[1]), []).append(int(entry))
            except (OSError, ValueError, IndexError):
                pass
    found, look = [], [pid]
    while look:
        found += (more := parents.get(look.pop(), []))
        look += more
    return found


def several(Shell, Operation):
    """NOCA's TerminalService, given and given back as a class: the routes and the start of the program use it as they do NOCA's."""

    class Shells:
        def __init__(self):
            self.front = Shell()
            self._active_operations, self._background_tasks = {}, {}

        def __getattr__(self, name):   # the files, the folder, the encoding: those of the shell that is in use
            return getattr(self.__dict__['front'], name)

        def __setattr__(self, name, value):
            setattr(self.front, name, value) if name == 'encoding' else super().__setattr__(name, value)

        async def run_command(self, cmd, timeout=None, working_directory=None):
            waited_for = asyncio.current_task() not in self._background_tasks.values()
            if waited_for:
                operation = Operation(str(uuid.uuid4()), cmd, self.get_working_directory(), timeout)
                operation.status, operation.task = 'running', asyncio.current_task()
                self._active_operations[operation.operation_id] = operation
            try:
                result = await self._run(cmd, timeout, working_directory)
            except asyncio.CancelledError:
                if waited_for:
                    operation.status, operation.completed_at = 'cancelled', time.time()
                    operation.result = sys.modules[Shell.__module__].TerminalResponse(success=False, error='Operation cancelled', working_directory=operation.working_directory, return_code=1)
                raise
            finally:
                if waited_for and not getattr(operation, 'wanted', False):
                    self._active_operations.pop(operation.operation_id, None)
            if waited_for:
                operation.result, operation.status, operation.completed_at = result, 'completed' if result.success else 'failed', time.time()
            return result

        async def _run(self, cmd, timeout, working_directory):
            if self.front._command_lock.locked():
                shell = Shell()
                shell.encoding = self.front.encoding
                shell.set_working_directory(self.front.get_working_directory())
                self.front = shell
            shell = self.front
            try:
                return await shell.run_command(cmd, timeout, working_directory)
            except asyncio.CancelledError:   # NOCA only stops waiting: the command went on, and the next one hung behind it
                for pid in below(shell._process.pid) if shell._process else ():
                    try:
                        os.kill(pid, signal.SIGKILL)
                    except OSError:
                        pass
                shell._close_session()
                shell._output_queue = queue.Queue()
                raise
            finally:
                if shell is not self.front:
                    shell._close_session()

        def get_operation_status(self, operation_id):
            operation = self._active_operations.get(operation_id)
            if operation:
                operation.wanted = True   # somebody will come back for the result
                task = self._background_tasks.get(operation_id) or getattr(operation, 'task', None)
                if operation.status == 'cancelled' and (not task or task.done()):
                    operation.status = 'failed'   # its processes are ended, see _run. NOCA takes only completed and failed for over, and would wait for ever
            return operation

    for name in ('start_async_command', '_run_async_command', 'get_active_operations', 'cleanup_completed_operations'):
        setattr(Shells, name, getattr(Shell, name))

    def cancel_operation(self, operation_id):
        operation = self._active_operations.get(operation_id)
        if operation and operation_id not in self._background_tasks and operation.status == 'running':
            operation.task.cancel()     # one that was waited for once
            return True
        return Shell.cancel_operation(self, operation_id)
    Shells.cancel_operation = cancel_operation
    return Shells
