using System.Windows;
using TitipPC.Admin.ViewModels;
using TitipPC.Shared;

namespace TitipPC.Admin;

public partial class MainWindow : Window
{
    public MainWindow()
    {
        InitializeComponent();
        ThemeManager.Attach(this);
        Closed += (_, _) => (DataContext as MainViewModel)?.Stop();
    }
}
