using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;

internal static class ComposeUp
{
    private static int Main(string[] args)
    {
        bool pause = !args.Contains("--no-pause");
        string[] composeArgs = args.Where(arg => arg != "--no-pause").ToArray();
        string root = Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, ".."));

        var steps = new Queue<string>();
        steps.Enqueue("compose up -d --build " + string.Join(" ", composeArgs.Select(Quote)));
        steps.Enqueue("image prune --force --filter label=com.semantica.image=explorer");

        int code = 0;
        while (steps.Count > 0 && code == 0)
        {
            code = Docker(steps.Dequeue(), root);
        }

        if (pause)
        {
            Console.WriteLine();
            Console.WriteLine(code == 0 ? "Done. Press Enter to close." : "Failed (exit " + code + "). Press Enter to close.");
            Console.ReadLine();
        }
        return code;
    }

    private static int Docker(string arguments, string root)
    {
        var info = new ProcessStartInfo("docker", arguments.Trim())
        {
            WorkingDirectory = root,
            UseShellExecute = false,
        };
        try
        {
            using (Process process = Process.Start(info))
            {
                process.WaitForExit();
                return process.ExitCode;
            }
        }
        catch (System.ComponentModel.Win32Exception)
        {
            Console.Error.WriteLine("docker was not found on PATH.");
            return 127;
        }
    }

    private static string Quote(string value)
    {
        return value.IndexOfAny(new[] { ' ', '\t', '"' }) < 0 ? value : "\"" + value.Replace("\"", "\\\"") + "\"";
    }
}
