// Animation Master: Previous Drawing. Assign a key in Edit > Keyboard Shortcuts > File > Scripts.
$.evalFile(new File(Folder.userData + "/Adobe/CEP/extensions/com.animationmaster.panel/jsx/engine.jsx"));
(function () {
    var reply = eval("(" + AM.call("step", { by: -1 }) + ")");
    if (!reply.ok) alert(reply.error, "Animation Master");
})();
